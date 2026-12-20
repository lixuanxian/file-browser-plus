import * as vscode from 'vscode';
import { formatPercent, formatSize, type UnitSystem } from './format';
import { createExcludeMatcher, DirectoryScan, ScanCancelled, sortedChildren, type SizeNode } from './scanner';
import { fileSystem } from './measurement';
import { CACHE_FRESH_MS, ProjectScanCache } from './scanCache';
import { t } from './text';

export const config = (uri?: vscode.Uri) => vscode.workspace.getConfiguration('fileBrowserPlus', uri);
export const units = () => config().get<UnitSystem>('unitSystem', 'binary');

interface FolderModel {
  folder: vscode.WorkspaceFolder;
  root: SizeNode | undefined;
  index: Map<string, SizeNode>;
  loading: boolean;
  error: string | undefined;
  updated: Date | undefined;
  exclude: (path: string) => boolean;
  dirty: Set<string>;
  session: DirectoryScan | undefined;
  sessionStarted: number;
  validated: number;
  cached: boolean;
}

export interface Entry { model: FolderModel; node: SizeNode | undefined; }

export function isEntry(value: unknown): value is Entry {
  return typeof value === 'object' && value !== null && 'model' in value;
}

export function entryUri(entry: Entry): vscode.Uri {
  return entry.node?.path ? vscode.Uri.joinPath(entry.model.folder.uri, entry.node.path) : entry.model.folder.uri;
}

export class FileExplorer implements vscode.TreeDataProvider<Entry>, vscode.Disposable {
  private readonly change = new vscode.EventEmitter<Entry | undefined>();
  readonly onDidChangeTreeData = this.change.event;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly models = new Map<string, FolderModel>();
  private readonly pending = new Set<string>();
  private readonly view: vscode.TreeView<Entry>;
  private running: Promise<void> | undefined;
  private generation = 0;
  private disposed = false;
  private paused = false;
  private cacheInvalidated = false;
  private ready: Promise<void> | undefined;
  private readonly cache: ProjectScanCache;

  constructor(private readonly output: vscode.OutputChannel, state: vscode.Memento) {
    this.cache = new ProjectScanCache(state);
    this.syncFolders();
    this.view = vscode.window.createTreeView('fileBrowserPlus.files', { treeDataProvider: this, showCollapseAll: true });
    this.disposables.push(this.view, this.change,
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.cacheInvalidated = false;
        this.reset();
      }),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (!event.affectsConfiguration('fileBrowserPlus')) return;
        if (event.affectsConfiguration('fileBrowserPlus.exclude')) this.reset();
        else this.redraw();
      })
    );
  }

  private reset(): void {
    this.generation++;
    this.pending.clear();
    this.paused = false;
    this.models.clear();
    this.syncFolders();
    this.invalidateCache();
    this.redraw();
  }

  private projectKey(): string { return JSON.stringify([...this.models.keys()].sort()); }
  private fingerprint(model: FolderModel): string {
    return JSON.stringify(config(model.folder.uri).get<string[]>('exclude', ['**/.git']));
  }

  private async restoreCache(): Promise<void> {
    const generation = this.generation;
    const folders = await this.cache.load(this.projectKey()).catch(error => { this.log(error); return []; });
    if (this.disposed || generation !== this.generation) return;
    for (const folder of folders) {
      const model = this.models.get(folder.uri);
      if (!model || model.dirty.size || model.root || folder.fingerprint !== this.fingerprint(model)) continue;
      model.root = folder.root;
      model.updated = new Date(folder.updated);
      model.validated = folder.validated;
      model.cached = true;
      this.indexModel(model);
    }
    this.redraw();
  }

  private invalidateCache(): void {
    if (this.cacheInvalidated) return;
    this.cacheInvalidated = true;
    void this.cache.invalidate(this.projectKey()).catch(error => this.log(error));
  }

  private async saveCache(): Promise<void> {
    const models = [...this.models.values()];
    if (this.disposed || !models.length || models.some(model => !model.root || model.session || model.dirty.size || model.error || model.root.errors)) return;
    this.cacheInvalidated = false;
    await this.cache.save(this.projectKey(), models.map(model => ({ uri: model.folder.uri.toString(),
      fingerprint: this.fingerprint(model), updated: model.updated!.getTime(), validated: model.validated, root: model.root! })))
      .catch(error => this.log(error));
  }

  private indexModel(model: FolderModel): void {
    model.index.clear();
    const directories: SizeNode[] = [];
    const index = (node: SizeNode) => {
      model.index.set(node.path, node);
      if (node.children.length) directories.push(node);
      if (node.error) this.output.appendLine(`${entryUri({ model, node }).toString()}: ${node.error}`);
    };
    index(model.root!);
    for (const directory of directories) for (const child of directory.children) index(child);
  }

  private syncFolders(): void {
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const key = folder.uri.toString();
      const exclude = createExcludeMatcher(config(folder.uri).get<string[]>('exclude', ['**/.git']));
      this.models.set(key, { folder, root: undefined, index: new Map(), loading: false, error: undefined,
        updated: undefined, exclude, dirty: new Set(), session: undefined, sessionStarted: 0, validated: 0, cached: false });
    }
  }

  markChanged(uri: vscode.Uri): void {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder) return;
    const key = folder.uri.toString();
    const model = this.models.get(key);
    if (!model || model.dirty.has('')) return;
    const path = this.relativePath(folder.uri, uri);
    if (model.exclude(path)) return;
    this.invalidateCache();
    if (!model.root && !model.session) {
      model.dirty.add('');
      return;
    }
    const firstChange = !model.dirty.size;
    if (model.dirty.size >= 1000) { model.dirty.clear(); model.dirty.add(''); }
    else model.dirty.add(path);
    if (firstChange) this.redraw();
  }

  private relativePath(root: vscode.Uri, uri: vscode.Uri): string {
    return uri.path.slice(root.path.replace(/\/$/, '').length).replace(/^\//, '');
  }

  async refresh(): Promise<void> {
    await this.ready;
    if (this.disposed) return;
    this.paused = false;
    this.generation++;
    this.invalidateCache();
    for (const [key, model] of this.models) {
      model.session = undefined;
      model.dirty.add('');
      this.pending.add(key);
    }
    return this.flush();
  }

  async stop(): Promise<void> {
    this.paused = true;
    this.generation++;
    this.redraw();
    await this.running;
  }

  async resume(): Promise<void> {
    await this.ready;
    await this.running;
    if (this.disposed || !this.paused) return;
    this.paused = false;
    for (const [key, model] of this.models) {
      if (model.session && (model.dirty.size || Date.now() - model.sessionStarted >= CACHE_FRESH_MS)) {
        model.session = undefined;
        model.dirty.add('');
      }
      if (model.session || !model.root || model.dirty.size || Date.now() - model.validated >= CACHE_FRESH_MS) this.pending.add(key);
    }
    this.redraw();
    return this.flush();
  }

  private async flush(): Promise<void> {
    if (this.running) await this.running;
    if (this.disposed || this.paused || !this.pending.size) return;
    if (this.running) return this.running;
    this.running = Promise.resolve(vscode.window.withProgress({ location: { viewId: 'fileBrowserPlus.files' } }, async () => {
      while (!this.disposed && !this.paused && this.pending.size) {
        const key = this.pending.values().next().value!;
        this.pending.delete(key);
        const model = this.models.get(key);
        if (!model) continue;
        const generation = this.generation;
        model.loading = true;
        model.error = undefined;
        this.redraw();
        let lastProgress = 0;
        const full = !model.root || model.dirty.has('') || Date.now() - model.validated >= CACHE_FRESH_MS;
        if (!model.session) {
          model.sessionStarted = Date.now();
          model.session = new DirectoryScan(fileSystem(model.folder.uri), model.folder.name, {
            exclude: config(model.folder.uri).get<string[]>('exclude', ['**/.git']),
            concurrency: config().get<number>('concurrency', 16),
            ...(model.root && !full ? { previous: model.root, previousIndex: model.index, dirtyPaths: [...model.dirty] } : {})
          });
          model.dirty.clear();
        }
        const session = model.session;
        try {
          const root = await session.run({
            isCancelled: () => this.disposed || generation !== this.generation,
            onProgress: entries => {
              if (this.disposed || this.paused || generation !== this.generation || Date.now() - lastProgress < 200) return;
              lastProgress = Date.now();
              this.view.message = t(`Scanning ${model.folder.name}: ${entries.toLocaleString()} entries…`,
                `正在扫描 ${model.folder.name}：${entries.toLocaleString()} 项…`);
            }
          });
          if (this.disposed || generation !== this.generation || session !== model.session) continue;
          model.root = root;
          model.session = undefined;
          model.cached = false;
          this.indexModel(model);
          model.updated = new Date();
          if (full) model.validated = Date.now();
        } catch (error) {
          if (!(error instanceof ScanCancelled)) {
            if (session === model.session) { model.session = undefined; model.dirty.add(''); }
            model.error = error instanceof Error ? error.message : String(error);
            this.log(error);
          }
          if (error instanceof ScanCancelled && this.models.get(key) === model) this.pending.add(key);
        } finally {
          model.loading = false;
          if (!this.disposed) this.redraw();
        }
      }
    })).then(() => this.saveCache()).finally(() => { this.running = undefined; });
    return this.running;
  }

  private redraw(): void {
    if (this.disposed) return;
    this.change.fire(undefined);
    void vscode.commands.executeCommand('setContext', 'fileBrowserPlus.scanPaused', this.paused);
    void vscode.commands.executeCommand('setContext', 'fileBrowserPlus.scanning', !this.paused && [...this.models.values()].some(model => model.loading));
    if (this.paused) {
      this.view.message = t('Scan stopped · Continue scanning or rescan from the toolbar.', '扫描已停止 · 可在工具栏继续扫描或重新扫描。');
      return;
    }
    if ([...this.models.values()].some(model => model.loading)) {
      this.view.message = t('Calculating sizes…', '正在统计大小…');
      return;
    }
    const models = [...this.models.values()];
    const size = models.reduce((sum, model) => sum + (model.root?.size ?? 0), 0);
    const errors = models.reduce((sum, model) => sum + (model.root?.errors ?? 0) + (model.error ? 1 : 0), 0);
    if (models.some(model => model.root || model.error)) this.view.message = (models.every(model => model.root) ? `${t('Total', '总计')} ${formatSize(size, units())}`
      : t('Incomplete scan', '扫描未完成'))
      + (models.some(model => model.cached) ? t(' · Cached', ' · 缓存') : '')
      + (models.some(model => model.dirty.size) ? t(' · Out of date', ' · 结果已过期') : '')
      + (errors ? t(' · Partial results — see tooltips / Output', ' · 部分统计，详见悬浮提示或输出面板') : '');
    else this.view.message = '';
    if (models.some(model => model.updated)) this.view.description = config().get<string>('sortBy', 'name') === 'name'
      ? t('By name', '按名称') : t('Largest first', '大文件优先');
    else this.view.description = '';
  }

  async getChildren(entry?: Entry): Promise<Entry[]> {
    if (!entry) {
      // Leave navigation to Explorer. Only load stored results when the user opens this view.
      await (this.ready ??= this.restoreCache());
      return [...this.models.values()].filter(model => model.root || model.error)
        .map(model => ({ model, node: model.root }));
    }
    return sortedChildren(entry.node?.children ?? [], config().get('sortBy', 'name')).map(node => ({ model: entry.model, node }));
  }

  getParent(entry: Entry): Entry | undefined {
    if (!entry.node?.path) return undefined;
    const position = entry.node.path.lastIndexOf('/');
    const node = entry.model.index.get(position < 0 ? '' : entry.node.path.slice(0, position));
    return node ? { model: entry.model, node } : undefined;
  }

  getTreeItem(entry: Entry): vscode.TreeItem {
    const { model, node } = entry;
    const root = !node?.path;
    const directory = root || node?.kind === 'directory';
    const item = new vscode.TreeItem(root ? model.folder.name : node!.name,
      directory ? root ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None);
    item.resourceUri = entryUri(entry);
    item.id = `${model.folder.uri.toString()}::${node?.path ?? ''}`;
    item.contextValue = root ? 'fileBrowserPlusRoot' : directory ? 'fileBrowserPlusDirectory' : 'fileBrowserPlusFile';
    item.iconPath = node?.errors || (root && model.error) ? new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'))
      : node?.kind === 'link' ? new vscode.ThemeIcon('file-symlink-file')
        : new vscode.ThemeIcon(directory ? 'folder' : 'file');
    item.description = node?.kind === 'link' || node?.kind === 'unknown' ? t('Skipped', '已跳过')
      : node?.error ? t('Unavailable', '无法读取')
        : node ? `${formatSize(node.size, units())}${node.errors ? ' ⚠' : ''}` : '—';
    if (root && model.loading) item.description = `${item.description} · ${t('Scanning…', '扫描中…')}`;
    if (root && this.paused) item.description = `${item.description} · ${t('Stopped', '已停止')}`;
    if (root && model.cached) item.description = `${item.description} · ${t('Cached', '缓存')}`;
    if (root && model.dirty.size) item.description += t(' · Out of date', ' · 结果已过期');
    if (root && model.error) item.description = t('Scan failed — calculate again to retry', '扫描失败，请重新计算');
    const tooltip = new vscode.MarkdownString();
    tooltip.appendText(item.resourceUri.fsPath).appendText('\n\n');
    if (node && node.kind !== 'link' && node.kind !== 'unknown') {
      tooltip.appendText(`${formatSize(node.size, units())} (${node.size.toLocaleString()} ${t('bytes', '字节')})\n\n`);
      if (directory) tooltip.appendText(t(`${node.files.toLocaleString()} files · ${node.folders.toLocaleString()} folders`,
        `${node.files.toLocaleString()} 个文件 · ${node.folders.toLocaleString()} 个文件夹`) + '\n\n');
      const parent = this.getParent(entry)?.node;
      if (parent) tooltip.appendText(`${formatPercent(node.size, parent.size)} ${t('of parent folder', '占父文件夹')}\n\n`);
      if (node.errors) tooltip.appendText(t(`${node.errors} inaccessible entries; total is partial.`, `${node.errors} 项无法读取，统计结果不完整。`) + '\n\n');
      if (node.skipped) tooltip.appendText(t(`${node.skipped} links / unsupported entries skipped.`, `已跳过 ${node.skipped} 个链接或不支持的条目。`) + '\n\n');
    }
    if (node?.kind === 'link') tooltip.appendText(t('Symbolic links are not followed to prevent double counting and loops.', '跳过符号链接，避免重复计数和循环扫描。'));
    if (node?.error) tooltip.appendText(node.error);
    if (root && model.error) tooltip.appendText(model.error);
    if (model.updated) tooltip.appendText(`\n\n${t('Updated', '更新于')} ${model.updated.toLocaleTimeString()}`);
    item.tooltip = tooltip;
    if (!directory && node?.kind === 'file') item.command = { command: 'fileBrowserPlus.preview', title: t('Open File', '打开文件'), arguments: [item.resourceUri] };
    return item;
  }

  snapshot(): { uri: string; size: number; files: number; folders: number; errors: number; scanning: boolean; paused: boolean; cached: boolean }[] {
    return [...this.models.values()].filter(model => model.root).map(model => ({
      uri: model.folder.uri.toString(), size: model.root!.size, files: model.root!.files,
      folders: model.root!.folders, errors: model.root!.errors, scanning: model.loading, paused: this.paused, cached: model.cached
    }));
  }

  private log(error: unknown): void { this.output.appendLine(String(error)); }

  dispose(): void {
    this.disposed = true;
    this.generation++;
    this.pending.clear();
    for (const disposable of this.disposables) disposable.dispose();
  }
}
