import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { memberPath, readableEntry } from './archive-index';
import { archiveInput, readArchive, type ArchiveDirectory } from './archive-listing';
import { previewLimit } from './preview-limit';
import { t } from './text';

export const archiveScheme = 'file-browser-plus-archive';

interface Mount {
  id: string;
  source: vscode.Uri;
  directory: ArchiveDirectory;
  files: Map<string, number>;
  folders: Set<string>;
  parent: Mount | undefined;
  parentLease: vscode.Disposable | undefined;
  refs: number;
  stale: boolean;
}
export interface ArchiveView extends vscode.Disposable {
  member(index: number): vscode.Uri | undefined;
}
interface FileEntry {
  mount: Mount;
  index: number;
}

export class ArchiveFiles implements vscode.FileSystemProvider, vscode.Disposable {
  private readonly changes = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changes.event;
  private readonly mounts = new Map<string, Mount>();
  private readonly lifetime = new AbortController();
  private readonly registration = vscode.workspace.registerFileSystemProvider(archiveScheme, this, {
    isReadonly: true,
    isCaseSensitive: true
  });
  // Serialize reads so a document with many images cannot start a worker for each resource at once.
  private idle: Promise<void> = Promise.resolve();
  private cached: (FileEntry & { bytes: Uint8Array }) | undefined;

  private lookup(uri: vscode.Uri): Mount | undefined {
    if (uri.scheme === archiveScheme) return this.mounts.get(uri.authority.split('-')[0]!);
    return undefined;
  }
  parent(uri: vscode.Uri): vscode.Uri | undefined {
    return this.lookup(uri)?.source;
  }
  parentFormat(uri: vscode.Uri): string | undefined {
    return this.lookup(uri)?.directory.format;
  }

  private hold(mount: Mount): vscode.Disposable {
    mount.refs++;
    let released = false;
    return {
      dispose: () => {
        if (released) return;
        released = true;
        if (--mount.refs === 0) {
          this.mounts.delete(mount.id);
          if (this.cached?.mount === mount) this.cached = undefined;
          mount.parentLease?.dispose();
        }
      }
    };
  }
  retain(uri: vscode.Uri): vscode.Disposable | undefined {
    const mount = this.lookup(uri);
    return mount && this.hold(mount);
  }

  attach(source: vscode.Uri, directory: ArchiveDirectory): ArchiveView {
    let mount = [...this.mounts.values()].find(
      (m) =>
        !m.stale &&
        m.source.toString() === source.toString() &&
        directory.format === m.directory.format &&
        directory.mtime === m.directory.mtime &&
        directory.size === m.directory.size
    );
    if (!mount) {
      const files = new Map<string, number>(),
        folders = new Set(['/']);
      for (const [index, entry] of directory.entries.entries()) {
        const path = memberPath(entry.path);
        if (!path || (entry.type !== 'directory' && !readableEntry(entry))) continue;
        if (entry.type === 'directory') folders.add(path);
        else if (!files.has(path)) files.set(path, index);
      }
      mount = {
        id: randomBytes(12).toString('hex'),
        source,
        directory,
        files,
        folders,
        parent: this.lookup(source),
        parentLease: this.retain(source),
        refs: 0,
        stale: false
      };
      this.mounts.set(mount.id, mount);
    }
    const active = mount;
    const lease = this.hold(active);
    return {
      dispose: () => lease.dispose(),
      member(index) {
        const entry = active.directory.entries[index];
        if (!entry || !readableEntry(entry)) return;
        const path = memberPath(entry.path)!;
        // Duplicate names remain independently selectable; relative siblings still resolve in the same archive.
        const authority = active.files.get(path) === index ? active.id : active.id + '-' + index;
        return vscode.Uri.from({ scheme: archiveScheme, authority, path });
      }
    };
  }

  invalidate(uri: vscode.Uri): void {
    for (const mount of this.mounts.values()) if (mount.source.toString() === uri.toString()) mount.stale = true;
  }
  private root(mount: Mount): Mount {
    for (;;) {
      if (mount.stale) throw this.changed();
      if (!mount.parent) return mount;
      mount = mount.parent;
    }
  }
  private changed(): vscode.FileSystemError {
    return vscode.FileSystemError.Unavailable(
      t(
        'The archive changed. Reopen its listing to preview the current files.',
        '压缩包已更改。请重新打开压缩包列表以预览当前文件。'
      )
    );
  }
  async verify(uri: vscode.Uri): Promise<void> {
    const mount = this.lookup(uri);
    if (!mount) throw vscode.FileSystemError.FileNotFound(uri);
    const root = this.root(mount);
    const stat = await vscode.workspace.fs.stat(root.source);
    if (stat.mtime !== root.directory.mtime || stat.size !== root.directory.size) {
      root.stale = true;
      throw this.changed();
    }
  }
  private file(uri: vscode.Uri, mount: Mount): FileEntry | undefined {
    const qualifier = uri.authority.split('-')[1];
    if (qualifier !== undefined) {
      const index = Number(qualifier),
        entry = mount.directory.entries[index];
      if (entry && readableEntry(entry) && memberPath(entry.path) === uri.path) return { mount, index };
    }
    const index = mount.files.get(uri.path);
    return index === undefined ? undefined : { mount, index };
  }
  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const mount = this.lookup(uri);
    if (!mount) throw vscode.FileSystemError.FileNotFound(uri);
    this.root(mount);
    const file = this.file(uri, mount);
    if (!file) this.readDirectory(uri);
    const size = file ? (mount.directory.entries[file.index]!.size ?? (await this.readFile(uri)).byteLength) : 0;
    return {
      type: file ? vscode.FileType.File : vscode.FileType.Directory,
      ctime: 0,
      mtime: mount.directory.mtime,
      size
    };
  }
  readDirectory(uri: vscode.Uri): [string, vscode.FileType][] {
    const mount = this.lookup(uri);
    if (!mount) throw vscode.FileSystemError.FileNotFound(uri);
    this.root(mount);
    if (this.file(uri, mount)) throw vscode.FileSystemError.FileNotADirectory(uri);
    const children = new Map<string, vscode.FileType>();
    const prefix = uri.path === '/' ? '/' : uri.path + '/';
    const add = (path: string, type: vscode.FileType) => {
      if (!path.startsWith(prefix) || path.length === prefix.length) return;
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (slash < 0) children.set(rest, type);
      else if (!children.has(rest.slice(0, slash))) children.set(rest.slice(0, slash), vscode.FileType.Directory);
    };
    for (const path of mount.folders) add(path, vscode.FileType.Directory);
    for (const path of mount.files.keys()) add(path, vscode.FileType.File);
    if (!children.size && !mount.folders.has(uri.path)) throw vscode.FileSystemError.FileNotFound(uri);
    return [...children];
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const mount = this.lookup(uri);
    const file = mount && this.file(uri, mount);
    if (!file) throw vscode.FileSystemError.FileNotFound(uri);
    const lease = this.hold(file.mount);
    const read = this.idle.then(async () => {
      this.lifetime.signal.throwIfAborted();
      await this.verify(uri);
      const bytes = await this.extract(file);
      await this.verify(uri);
      return this.cached?.bytes === bytes ? bytes.slice() : bytes;
    });
    this.idle = read.then(
      () => {},
      () => {}
    );
    try {
      return await read;
    } finally {
      lease.dispose();
    }
  }

  private async extract(file: FileEntry): Promise<Uint8Array> {
    const { mount, index } = file;
    const signal = this.lifetime.signal;
    signal.throwIfAborted();
    if (this.cached?.mount === mount && this.cached.index === index) return this.cached.bytes;
    const parent = mount.parent && this.file(mount.source, mount.parent);
    if (!parent && mount.source.scheme === archiveScheme) throw vscode.FileSystemError.FileNotFound(mount.source);
    const limit = previewLimit();
    // The listing already checked the source. Reuse that approval while its stat still matches.
    const input = parent ? { bytes: await this.extract(parent) } : await archiveInput(mount.source, signal,
      Math.max(limit, mount.directory.size, mount.directory.bytesRead));
    signal.throwIfAborted();
    const path = mount.directory.entries[index]!.path;
    const result = await readArchive<Uint8Array>(input, mount.source, mount.directory.format, signal, limit, { index, path });
    if (result.byteLength <= 16 * 1024 * 1024) this.cached = { mount, index, bytes: result };
    return result;
  }

  watch(): vscode.Disposable {
    return { dispose() {} };
  }
  createDirectory(): never {
    throw vscode.FileSystemError.NoPermissions();
  }
  writeFile(): never {
    throw vscode.FileSystemError.NoPermissions();
  }
  delete(): never {
    throw vscode.FileSystemError.NoPermissions();
  }
  rename(): never {
    throw vscode.FileSystemError.NoPermissions();
  }

  dispose(): void {
    this.lifetime.abort();
    this.registration.dispose();
    this.changes.dispose();
    this.cached = undefined;
    this.mounts.clear();
  }
}
