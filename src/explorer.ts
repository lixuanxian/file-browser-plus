import * as vscode from 'vscode';
import { formatPercent, formatSize, type UnitSystem } from './format';
import { createExcludeMatcher, createNode, ScanCancelled, scanDirectory, sortedChildren, type SizeNode } from './scanner';
import { fileSystem } from './measurement';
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
}

export interface Entry { model: FolderModel; node: SizeNode | undefined; measured?: boolean; }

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
  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;
  private disposed = false;

  constructor(private readonly output: vscode.OutputChannel) {
    this.syncFolders();
    this.view = vscode.window.createTreeView('fileBrowserPlus.files', { treeDataProvider: this, showCollapseAll: true });
    this.disposables.push(this.view, this.change,
      this.view.onDidChangeVisibility(event => {
        if (event.visible) void this.refresh().catch(error => this.log(error));
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.generation++;
        this.syncFolders();
        void this.refresh(undefined, false).catch(error => this.log(error));
      }),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (!event.affectsConfiguration('fileBrowserPlus')) return;
        if (event.affectsConfiguration('fileBrowserPlus.exclude') || event.affectsConfiguration('fileBrowserPlus.concurrency')) {
          this.generation++;
          this.syncFolders();
          void this.refresh(undefined, false).catch(error => this.log(error));
        } else {
          if (event.affectsConfiguration('fileBrowserPlus.autoRefresh')) {
            this.clearTimer();
            this.pending.clear();
            if (config().get('autoRefresh', true)) void this.refresh(undefined, false).catch(error => this.log(error));
          }
          this.redraw();
        }
      })
    );
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    this.disposables.push(watcher, watcher.onDidCreate(uri => this.queueChange(uri)),
      watcher.onDidChange(uri => this.queueChange(uri)), watcher.onDidDelete(uri => this.queueChange(uri)),
      vscode.workspace.onDidSaveTextDocument(document => this.queueChange(document.uri)));
    if (this.view.visible) void this.refresh().catch(error => this.log(error));
  }

  private syncFolders(): void {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const keys = new Set(folders.map(folder => folder.uri.toString()));
    for (const key of this.models.keys()) {
      if (!keys.has(key)) { this.models.delete(key); this.pending.delete(key); }
    }
    for (const folder of folders) {
      const key = folder.uri.toString();
      const exclude = createExcludeMatcher(config(folder.uri).get<string[]>('exclude', ['**/.git']));
      const existing = this.models.get(key);
      if (existing) { existing.folder = folder; existing.exclude = exclude; }
      else this.models.set(key, { folder, root: undefined, index: new Map(), loading: false, error: undefined, updated: undefined, exclude });
    }
    this.change.fire(undefined);
  }

  private queueChange(uri: vscode.Uri): void {
    if (!config().get('autoRefresh', true)) return;
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder) return;
    const key = folder.uri.toString();
    const model = this.models.get(key);
    if (!model || model.exclude(this.relativePath(folder.uri, uri))) return;
    this.pending.add(key);
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush(false).catch(error => this.log(error));
    }, Math.max(300, config().get<number>('refreshDelay', 1500)));
  }

  private relativePath(root: vscode.Uri, uri: vscode.Uri): string {
    return uri.path.slice(root.path.replace(/\/$/, '').length).replace(/^\//, '');
  }

  async refresh(entry?: Entry, force = true): Promise<void> {
    if (this.disposed) return;
    this.clearTimer();
    if (entry) this.pending.add(entry.model.folder.uri.toString());
    else for (const key of this.models.keys()) this.pending.add(key);
    return this.flush(force);
  }

  private async flush(force: boolean): Promise<void> {
    if (this.disposed || (!force && !this.view.visible)) return;
    if (this.running) return this.running;
    this.running = Promise.resolve(vscode.window.withProgress({ location: { viewId: 'fileBrowserPlus.files' } }, async () => {
      while (!this.disposed && this.pending.size) {
        const key = this.pending.values().next().value!;
        this.pending.delete(key);
        const model = this.models.get(key);
        if (!model) continue;
        const generation = this.generation;
        model.loading = true;
        model.error = undefined;
        this.redraw();
        let lastProgress = 0;
        try {
          const root = await scanDirectory(fileSystem(model.folder.uri), model.folder.name, {
            exclude: config(model.folder.uri).get<string[]>('exclude', ['**/.git']),
            concurrency: config().get<number>('concurrency', 16),
            isCancelled: () => this.disposed || generation !== this.generation,
            onProgress: entries => {
              if (this.disposed || Date.now() - lastProgress < 200) return;
              lastProgress = Date.now();
              this.view.message = t(`Scanning ${model.folder.name}: ${entries.toLocaleString()} entries…`,
                `正在扫描 ${model.folder.name}：${entries.toLocaleString()} 项…`);
            }
          });
          model.root = root;
          model.index.clear();
          const queue = [root];
          for (let i = 0; i < queue.length; i++) {
            const node = queue[i]!;
            model.index.set(node.path, node);
            for (const child of node.children) queue.push(child);
            if (node.error) this.output.appendLine(`${entryUri({ model, node }).toString()}: ${node.error}`);
          }
          model.updated = new Date();
        } catch (error) {
          if (!(error instanceof ScanCancelled)) {
            model.error = error instanceof Error ? error.message : String(error);
            this.log(error);
          }
        } finally {
          model.loading = false;
          if (!this.disposed) this.redraw();
        }
      }
    })).then(() => undefined).finally(() => { this.running = undefined; });
    return this.running;
  }

  private redraw(): void {
    if (this.disposed) return;
    this.change.fire(undefined);
    if ([...this.models.values()].some(model => model.loading)) {
      this.view.message = t('Calculating sizes…', '正在统计大小…');
      return;
    }
    const models = [...this.models.values()];
    const size = models.reduce((sum, model) => sum + (model.root?.size ?? 0), 0);
    const errors = models.reduce((sum, model) => sum + (model.root?.errors ?? 0) + (model.error ? 1 : 0), 0);
    if (models.length) this.view.message = `${t('Total', '总计')} ${formatSize(size, units())}`
      + (errors ? t(' · Partial results — see tooltips / Output', ' · 部分统计，详见悬浮提示或输出面板') : '');
    else delete this.view.message;
    if (models.some(model => model.updated)) this.view.description = config().get<string>('sortBy', 'name') === 'name'
      ? t('By name', '按名称') : t('Largest first', '大文件优先');
    else delete this.view.description;
  }

  async getChildren(entry?: Entry): Promise<Entry[]> {
    if (!entry) return [...this.models.values()].sort((a, b) => a.folder.index - b.folder.index)
      .map(model => ({ model, node: model.root }));
    if (entry.node && entry.measured !== false) {
      return sortedChildren(entry.node.children, config().get('sortBy', 'name')).map(node => ({ model: entry.model, node }));
    }
    // A first recursive measurement can take minutes. Navigation only needs one directory listing.
    try {
      const items = await vscode.workspace.fs.readDirectory(entryUri(entry));
      const prefix = entry.node?.path ? entry.node.path + '/' : '';
      const nodes = items.filter(([name]) => !entry.model.exclude(prefix + name))
        .map(([name, type]) => createNode(name, prefix + name, type));
      return sortedChildren(nodes, 'name').map(node => ({ model: entry.model, node, measured: false }));
    } catch (error) {
      this.log(error);
      return [];
    }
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
        : entry.measured === false ? '…' : node ? `${formatSize(node.size, units())}${node.errors ? ' ⚠' : ''}` : t('Waiting to scan', '等待扫描');
    if (root && model.loading) item.description = `${item.description} · ${t('Scanning…', '扫描中…')}`;
    if (root && model.error) item.description = t('Scan failed — refresh to retry', '扫描失败，请刷新重试');
    const tooltip = new vscode.MarkdownString();
    tooltip.appendText(item.resourceUri.fsPath).appendText('\n\n');
    if (entry.measured !== false && node && node.kind !== 'link' && node.kind !== 'unknown') {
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

  snapshot(): { uri: string; size: number; files: number; folders: number; errors: number }[] {
    return [...this.models.values()].filter(model => model.root).map(model => ({
      uri: model.folder.uri.toString(), size: model.root!.size, files: model.root!.files,
      folders: model.root!.folders, errors: model.root!.errors
    }));
  }

  private log(error: unknown): void { this.output.appendLine(String(error)); }
  private clearTimer(): void { if (this.timer) { clearTimeout(this.timer); this.timer = undefined; } }

  dispose(): void {
    this.disposed = true;
    this.generation++;
    this.pending.clear();
    this.clearTimer();
    for (const disposable of this.disposables) disposable.dispose();
  }
}
