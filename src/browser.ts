import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { escapeHtml as e } from './html';
import { formatSize } from './format';
import { units } from './explorer';
import { t } from './text';
import { protectedRoot } from './management';
import { previewKind } from './formats';
import { isIworkPackage } from './iwork-package';

import { MediaEndpoint } from './playback';

type Action = 'preview' | 'previewWith' | 'inspect' | 'delete' | 'newFolder';
interface Row { name: string; directory: boolean; kind: string; size?: number; modified?: number; displaySize?: string; }
const label = (uri: vscode.Uri) => uri.path.replace(/\/$/, '').split('/').pop() || uri.fsPath;

export class FolderBrowser implements vscode.Disposable {
  private readonly panel: vscode.WebviewPanel;
  private readonly player: MediaEndpoint;
  private track: vscode.Uri | undefined;
  private readonly listeners: vscode.Disposable[] = [];
  private history: vscode.Uri[];
  private position = 0;
  private generation = 0;
  private rows: Row[] = [];
  private crumbs: vscode.Uri[] = [];
  private watcher: vscode.FileSystemWatcher | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly root: vscode.Uri, initial: vscode.Uri, extensionUri: vscode.Uri,
    private readonly action: (action: Action, uri: vscode.Uri, offset?: number) => Promise<unknown>, onClose: () => void) {
    this.history = [initial];
    const media = vscode.Uri.joinPath(extensionUri, 'media');
    this.panel = vscode.window.createWebviewPanel('fileBrowserPlus.browser', label(initial), vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [media, root], retainContextWhenHidden: true });
    this.player = new MediaEndpoint(this.panel.webview);
    this.listeners.push(this.player, this.panel.onDidDispose(() => { this.dispose(); onClose(); }),
      this.panel.webview.onDidReceiveMessage(message => this.receive(message).catch(error => vscode.window.showErrorMessage(String(error)))));
    const resource = (name: string) => e(this.panel.webview.asWebviewUri(vscode.Uri.joinPath(media, name)).toString());
    const nonce = randomBytes(18).toString('base64');
    const btn = (id: string, en: string, zh: string) => '<button id="' + id + '">' + e(t(en, zh)) + '</button>';
    this.panel.webview.html = `<!doctype html><html lang="${e(vscode.env.language)}"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${this.panel.webview.cspSource}; media-src ${this.panel.webview.cspSource} blob:; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
      <link rel="stylesheet" href="${resource('browser.css')}"></head><body>
      <header><h1 id="folder-title">${e(label(initial))}</h1><nav aria-label="${e(t('Folder navigation', '目录导航'))}" id="navigation">
      ${btn('back','Back','后退')}${btn('forward','Forward','前进')}${btn('up','Up','上一级')}${btn('refresh','Refresh','刷新')}
      </nav><nav id="crumbs" aria-label="${e(t('Path', '路径'))}"></nav></header>
      <main><div class="tools"><input type="search" id="filter" aria-label="${e(t('Filter by name','按名称筛选'))}" placeholder="${e(t('Filter by name…','按名称筛选…'))}">
      ${btn('previewWith','Preview With…','选择预览方式…')}${btn('newFolder','New folder','新建文件夹')}${btn('inspect','Properties','属性')}${btn('delete','Delete','删除')}</div>
      <p role="status" id="status"></p><table><thead><tr><th><button data-sort="name">${t('Name','名称')}</button></th>
      <th>${t('Type','类型')}</th><th><button data-sort="size">${t('Size','大小')}</button></th>
      <th><button data-sort="modified">${t('Modified','修改时间')}</button></th></tr></thead><tbody id="rows"></tbody></table>
      ${btn('more','Show more','显示更多')}</main><aside class="dock" hidden aria-label="${e(t('Audio player','音频播放器'))}">
      <div class="track-info"><span id="transport-state"></span><strong id="track-name"></strong></div>
      <audio controls preload="metadata"></audio><div class="dock-actions"><button id="resume" hidden>${e(t('Play','播放'))}</button><button id="compatibility">${e(t('Use bundled codecs','使用内置解码器'))}</button>
      ${btn('popout','Open in tab','在标签页播放')}</div><span id="play-status" role="status"></span></aside><script nonce="${nonce}" src="${resource('playback.js')}"></script><script nonce="${nonce}" src="${resource('browser.js')}"></script></body></html>`;
    this.watch();
  }

  get current(): vscode.Uri { return this.history[this.position]!; }
  show(): void { this.panel.reveal(); }
  async navigate(uri: vscode.Uri): Promise<void> {
    if (uri.toString() !== this.current.toString()) {
      this.history.splice(this.position + 1);
      this.history.push(uri);
      this.position = this.history.length - 1;
      this.watch();
    }
    await this.refresh();
  }
  private watch(): void {
    this.watcher?.dispose();
    this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.current, '*'));
    const changed = () => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => { void this.refresh(); }, 350);
    };
    this.watcher.onDidChange(changed); this.watcher.onDidCreate(changed); this.watcher.onDidDelete(changed);
  }

  async refresh(): Promise<void> {
    if (this.disposed) return;
    const version = ++this.generation;
    const current = this.current;
    const crumbs = [current];
    while (crumbs[0]!.path !== this.root.path) {
      const parent = vscode.Uri.joinPath(crumbs[0]!, '..');
      if (parent.path === crumbs[0]!.path) break;
      crumbs.unshift(parent);
    }
    let error: string | undefined;
    let rows: Row[] = [];
    let protectedNames: string[] = [];
    const publish = async () => {
      if (version !== this.generation || this.disposed) return;
      this.rows = rows;
      this.crumbs = crumbs;
      this.panel.title = label(current) + ' · ' + t('File Browser Plus', '增强文件浏览器');
      await this.panel.webview.postMessage({ version, rows, crumbs: crumbs.map(label), location: current.toString(),
        canBack: this.position > 0, canForward: this.position + 1 < this.history.length, canUp: crumbs.length > 1,
        writable: vscode.workspace.fs.isWritableFileSystem(current.scheme) !== false,
        protectedNames, error });
    };
    try {
      const entries = await vscode.workspace.fs.readDirectory(current);
      rows = entries.map(([name, type]) => {
        const directory = !!(type & vscode.FileType.Directory);
        const kind = type & vscode.FileType.SymbolicLink ? t('Link','链接') : directory ? t('Folder','文件夹') :
          (previewKind(name) ?? name.split('.').slice(1).pop() ?? t('File','文件')).toUpperCase();
        return { name, directory, kind };
      });
      protectedNames = rows.filter(row => row.directory && protectedRoot(vscode.Uri.joinPath(current, row.name))).map(row => row.name);
      // A sizeable or remote folder is navigable while the provider is still looking up dates and sizes.
      if (rows.length > 150 || current.scheme !== 'file') await publish();
      const unitSystem = units();
      let index = 0;
      const collect = async () => {
        while (index < rows.length && version === this.generation) {
          const row = rows[index++]!;
          try {
            const stat = await vscode.workspace.fs.stat(vscode.Uri.joinPath(current, row.name));
            if (!row.directory) { row.size = stat.size; row.displaySize = formatSize(stat.size, unitSystem); }
            row.modified = stat.mtime;
          } catch { /* Keep unreadable entries available for their properties. */ }
        }
      };
      await Promise.all(Array.from({ length: Math.min(16, rows.length) }, collect));
    } catch (reason) { error = String(reason); }
    await publish();
  }

  private async receive(value: unknown): Promise<void> {
    if (!value || typeof value !== 'object' || !('action' in value) || this.disposed) return;
    if (value.action === 'ready' || value.action === 'refresh') { await this.refresh(); return; }
    if (value.action === 'popout' && this.track) {
      const offset = 'offset' in value && typeof value.offset === 'number' && Number.isFinite(value.offset) ? Math.max(0, value.offset) : 0;
      await this.action('preview', this.track, offset);
      return;
    }
    if (!('version' in value) || value.version !== this.generation) return;
    const index = 'index' in value && typeof value.index === 'number' && Number.isInteger(value.index) ? value.index : -1;
    switch (value.action) {
      case 'back': case 'forward': {
        const next = this.position + (value.action === 'back' ? -1 : 1);
        if (next < 0 || next >= this.history.length) return;
        this.position = next; this.watch(); await this.refresh(); return;
      }
      case 'up': case 'crumb': {
        const uri = this.crumbs[value.action === 'up' ? this.crumbs.length - 2 : index];
        if (uri) await this.navigate(uri);
        return;
      }
      case 'newFolder': await this.action('newFolder', this.current); return;
    }
    const row = this.rows[index];
    if (!row && value.action === 'inspect' && index === -1) { await this.action('inspect', this.current); return; }
    if (!row) return;
    const uri = vscode.Uri.joinPath(this.current, row.name);
    if (value.action === 'open') {
      if (row.directory && !(previewKind(uri.path) === 'iwork' && await isIworkPackage(uri))) await this.navigate(uri);
      else if (previewKind(uri.path) === 'audio') {
        if (uri.toString() !== this.track?.toString()) this.player.select(uri);
        this.track = uri;
        await this.panel.webview.postMessage({ type: 'inlineAudio', track: uri.toString(), name: row.name,
          url: this.panel.webview.asWebviewUri(uri).toString() });
      } else await this.action('preview', uri);
    } else if (value.action === 'previewWith' && !row.directory) await this.action('previewWith', uri);
    else if (value.action === 'inspect' || value.action === 'delete') await this.action(value.action, uri);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.watcher?.dispose();
    for (const listener of this.listeners) listener.dispose();
    this.panel.dispose();
  }
}
