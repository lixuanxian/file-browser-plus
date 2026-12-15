import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { config, units } from './explorer';
import { formatSize } from './format';
import { measureResource } from './measurement';
import { ScanCancelled, type SizeNode } from './scanner';
import { t } from './text';

import { escapeHtml } from './html';
import { permissions, type PermissionInfo } from './permissions';
import { protectedRoot } from './management';

export class ResourceProperties implements vscode.Disposable {
  private readonly panel: vscode.WebviewPanel;
  private readonly listeners: vscode.Disposable[] = [];
  private generation = 0;
  private disposed = false;
  private scanning = false;
  private cancelled = false;
  private stat: vscode.FileStat | undefined;
  private access: PermissionInfo | undefined;
  private result: SizeNode | undefined;
  private error: string | undefined;

  constructor(readonly uri: vscode.Uri, private readonly openTree: (uri: vscode.Uri) => Promise<void>,
    private readonly onDispose: () => void,
    private readonly manage?: (action: 'newFolder' | 'permissions' | 'delete', uri: vscode.Uri) => Promise<void>) {
    const name = uri.path.split('/').pop() || uri.fsPath;
    this.panel = vscode.window.createWebviewPanel('fileBrowserPlus.properties',
      t(`Properties: ${name}`, `属性：${name}`), vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
    this.listeners.push(this.panel.onDidDispose(() => this.dispose()),
      this.panel.webview.onDidReceiveMessage(async (message: unknown) => {
        if (this.disposed || typeof message !== 'object' || message === null || !('action' in message)) return;
        try {
          switch (message.action) {
            case 'refresh': await this.refresh(); break;
            case 'calculate': await this.refresh(true); break;
            case 'cancel': this.generation++; this.scanning = false; this.cancelled = true; this.render(); break;
            case 'copyPath': await vscode.env.clipboard.writeText(this.uri.fsPath); break;
            case 'copySize': if (this.result) await vscode.env.clipboard.writeText(String(this.result.size)); break;
            case 'newFolder': case 'permissions': case 'delete': await this.manage?.(message.action, this.uri); break;
            case 'tree': await this.openTree(this.uri); break;
          }
        } catch (error) {
          void vscode.window.showErrorMessage(String(error));
        }
      }));
  }

  show(): void { this.panel.reveal(vscode.ViewColumn.Beside); }

  async refresh(calculateFolder = false): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.generation;
    const isCancelled = () => this.disposed || this.generation !== generation;
    this.scanning = calculateFolder;
    this.cancelled = false;
    this.error = undefined;
    this.result = undefined;
    if (!calculateFolder) {
      this.stat = undefined;
      this.access = undefined;
    }
    this.render();
    let reported = 0;
    try {
      const stat = await vscode.workspace.fs.stat(this.uri);
      if (isCancelled()) return;
      const access = calculateFolder && this.access && this.stat?.type === stat.type
        ? this.access : await permissions(this.uri, stat, true);
      if (isCancelled()) return;
      this.access = access;
      this.stat = stat;
      if (stat.type & vscode.FileType.Directory && !calculateFolder) return;
      const result = await measureResource(this.uri, {
        concurrency: config().get<number>('concurrency', 16), isCancelled,
        onProgress: entries => {
          if (isCancelled() || Date.now() - reported < 200) return;
          reported = Date.now();
          void this.panel.webview.postMessage({ type: 'progress', generation, text:
            t(`Calculating… ${entries.toLocaleString()} entries`, `正在统计… ${entries.toLocaleString()} 项`) });
        }
      }, stat);
      if (isCancelled()) return;
      if (result.error) throw new Error(result.error);
      this.result = result;
    } catch (error) {
      if (isCancelled() || error instanceof ScanCancelled) return;
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (!isCancelled()) { this.scanning = false; this.render(); }
    }
  }

  snapshot() {
    return {
      uri: this.uri.toString(), scanning: this.scanning, cancelled: this.cancelled,
      size: this.result?.size, files: this.result?.files, folders: this.result?.folders,
      errors: this.result?.errors, error: this.error, type: this.stat?.type,
      ctime: this.stat?.ctime, mtime: this.stat?.mtime, permissions: this.access?.text, owner: this.access?.owner
    };
  }

  private render(): void {
    if (this.disposed) return;
    const e = escapeHtml;
    const nonce = randomBytes(18).toString('base64');
    const name = this.uri.path.split('/').pop() || this.uri.fsPath;
    const directory = Boolean(this.stat && this.stat.type & vscode.FileType.Directory);
    const link = Boolean(this.stat && this.stat.type & vscode.FileType.SymbolicLink);
    const type = this.stat ? directory ? t('Folder', '文件夹') : this.stat.type & vscode.FileType.File
      ? t('File', '文件') : t('Unknown', '未知') : '—';
    const date = (value: number | undefined) => value && Number.isFinite(value)
      ? new Date(value).toLocaleString(vscode.env.language) : t('Not provided', '未提供');
    const row = (label: string, value: string) => `<dt>${e(label)}</dt><dd>${e(value)}</dd>`;
    const result = this.result;
    const message = this.error ?? (this.cancelled ? t('Calculation cancelled.', '统计已取消。')
      : this.scanning ? t('Calculating size…', '正在统计大小…')
        : !this.stat ? t('Loading properties…', '正在读取属性…')
        : !result ? t('Calculate folder size to see the total and item counts.', '点击“计算文件夹大小”查看总大小和文件数量。')
        : result.errors ? t(`Partial total: ${result.errors} inaccessible entries.`, `部分统计：${result.errors} 项无法读取。`)
          : t('All accessible contents included.', '已包含所选路径下的全部可访问内容。'));
    const folderIcon = '<path d="M3 6h6l2 2h10v12H3V6Z"/><path d="M7 12h10M7 16h6"/>';
    const fileIcon = '<path d="M6 3h8l4 4v14H6V3Z"/><path d="M14 3v5h4M9 12h6M9 16h6"/>';
    this.panel.webview.html = `<!DOCTYPE html>
<html lang="${e(vscode.env.language)}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<title>${e(t('Properties', '属性'))}</title><style nonce="${nonce}">
body{font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);color:var(--vscode-foreground);background:var(--vscode-editor-background);padding:28px;margin:0}
main{max-width:760px;margin:auto}header{display:flex;align-items:center;gap:16px;margin-bottom:28px}.icon{width:40px;height:40px;flex-shrink:0;color:var(--vscode-textLink-foreground)}
h1{font-size:22px;font-weight:600;margin:0;overflow-wrap:anywhere}.eyebrow{font-size:12px;color:var(--vscode-descriptionForeground);margin:0 0 6px}
.summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:16px;margin-bottom:24px}.card{border:1px solid var(--vscode-widget-border,var(--vscode-panel-border));border-radius:8px;padding:18px}
.label{color:var(--vscode-descriptionForeground);font-size:12px;margin:0 0 10px}.size{font-size:30px;font-weight:600;margin:0 0 8px}.unit{font-size:14px}.detail{color:var(--vscode-descriptionForeground);overflow-wrap:anywhere;margin:0;line-height:1.7}
dl{display:grid;grid-template-columns:125px minmax(0,1fr);gap:18px 20px;margin:0;padding:22px 0;border-top:1px solid var(--vscode-panel-border);border-bottom:1px solid var(--vscode-panel-border)}
dt{color:var(--vscode-descriptionForeground)}dd{margin:0;overflow-wrap:anywhere;white-space:pre-wrap;user-select:text}.status{margin:20px 0;line-height:1.7}.warning{color:var(--vscode-editorWarning-foreground)}.error{color:var(--vscode-errorForeground)}
.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:22px}button{font:inherit;background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:1px solid var(--vscode-button-border,transparent);border-radius:3px;padding:8px 12px;cursor:pointer}
button:hover{background:var(--vscode-button-hoverBackground)}button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}button:disabled{opacity:.45;cursor:default}.secondary{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}.secondary:hover{background:var(--vscode-button-secondaryHoverBackground)}
footer{margin-top:24px;font-size:12px;color:var(--vscode-descriptionForeground);line-height:1.7}@media(max-width:420px){body{padding:16px}dl{grid-template-columns:1fr;gap:8px}dd{margin-bottom:10px}}
</style></head><body><main>
<header><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">${directory ? folderIcon : fileIcon}</svg><div><p class="eyebrow">${e(t('FILE BROWSER PLUS · PROPERTIES', '增强文件浏览器 · 属性'))}</p><h1>${e(name)}</h1></div></header>
<section class="summary" aria-label="${e(t('Size', '大小'))}"><div class="card"><p class="label">${e(t('Size', '大小'))}</p><p class="size">${e(result ? formatSize(result.size, units()) : '—')}</p><p class="detail">${e(result ? `${result.size.toLocaleString()} ${t('bytes', '字节')}` : this.scanning ? t('Calculating…', '计算中…') : t('Not calculated', '未计算'))}</p></div>
${directory ? `<div class="card"><p class="label">${e(t('Contains', '包含'))}</p><p class="size">${result ? result.files.toLocaleString() : '—'} <span class="unit">${e(t('files', '个文件'))}</span></p><p class="detail">${result ? result.folders.toLocaleString() : '—'} ${e(t('subfolders', '个子文件夹'))}</p></div>` : ''}</section>
<dl>${row(t('Name', '名称'), name)}${row(t('Type', '类型'), type + (link ? t(' (symbolic link)', '（符号链接）') : ''))}
${row(t('Full path', '完整路径'), this.uri.fsPath)}${this.uri.scheme !== 'file' ? row('URI', this.uri.toString()) : ''}
${row(t('Created', '创建时间'), date(this.stat?.ctime))}${row(t('Modified', '修改时间'), date(this.stat?.mtime))}
${row(t('Permissions', '权限'), this.access?.text ?? '—')}
${this.access?.owner ? row(t('Owner', '所有者'), this.access.owner) : ''}
${this.access?.rules ? row(t('Access rules', '访问规则'), this.access.rules.join('\n') || t('No access rules reported.', '未报告访问规则。')) : ''}
${row(t('Attributes', '属性'), this.stat?.permissions === undefined ? t('Not provided', '未提供')
      : this.stat.permissions & vscode.FilePermission.Readonly ? t('Read-only', '只读') : t('No read-only flag', '未标记为只读'))}</dl>
<p id="status" role="status" aria-live="polite" class="status${this.error ? ' error' : result?.errors ? ' warning' : ''}">${e(message)}</p>
${result?.skipped ? `<p class="detail">${e(t(`${result.skipped} child links / unsupported entries skipped.`, `已跳过 ${result.skipped} 个子链接或不支持的条目。`))}</p>` : ''}
<div class="actions">${this.scanning ? `<button data-action="cancel">${e(t('Stop calculation', '停止统计'))}</button>`
      : `${directory ? `<button data-action="calculate">${e(result ? t('Recalculate', '重新计算') : t('Calculate Folder Size', '计算文件夹大小'))}</button>` : ''}
<button class="${directory ? 'secondary' : ''}" data-action="refresh">${e(t('Refresh properties', '刷新属性'))}</button>`}
<button class="secondary" data-action="copyPath">${e(t('Copy path', '复制路径'))}</button><button class="secondary" data-action="copySize" ${result ? '' : 'disabled'}>${e(t('Copy bytes', '复制字节数'))}</button>
${this.manage && this.access?.editable ? `<button class="secondary" data-action="permissions">${e(t('Edit permissions', '编辑权限'))}</button>` : ''}
${this.manage && directory ? `<button class="secondary" data-action="newFolder">${e(t('New folder', '新建文件夹'))}</button>` : ''}
${this.manage && this.stat && !protectedRoot(this.uri) ? `<button class="secondary" data-action="delete">${e(t('Delete', '删除'))}</button>` : ''}
<button class="secondary" data-action="tree">${e(t('Open Tree Size in Terminal', '在终端中查看大小树'))}</button></div>
<footer>${e(t('Logical file size. Workspace exclusion rules do not apply to Properties. Dates and attributes are supplied by the filesystem.',
      '显示文件逻辑大小。属性统计不受工作区排除规则影响。时间与属性由文件系统提供。'))}</footer>
</main><script nonce="${nonce}">const vscode=acquireVsCodeApi();document.querySelectorAll('button[data-action]').forEach(button=>button.addEventListener('click',()=>vscode.postMessage({action:button.dataset.action})));window.addEventListener('message',event=>{if(${this.scanning} && event.data.type==='progress' && event.data.generation===${this.generation}){document.getElementById('status').textContent=event.data.text;}});</script></body></html>`;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    for (const listener of this.listeners) listener.dispose();
    this.panel.dispose();
    this.onDispose();
  }
}
