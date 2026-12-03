import * as vscode from 'vscode';
import { config, units } from './explorer';
import { scanFolder } from './measurement';
import { formatSize, formatSizeTree, terminalText } from './format';
import { ScanCancelled, type SizeNode } from './scanner';
import { t } from './text';

/** A shell-independent terminal: paths and filenames are never sent as shell commands. */
export class TreeSizeTerminal implements vscode.Pseudoterminal, vscode.Disposable {
  private readonly write = new vscode.EventEmitter<string>();
  private readonly exit = new vscode.EventEmitter<void>();
  readonly onDidWrite = this.write.event;
  readonly onDidClose = this.exit.event;
  private generation = 0;
  private disposed = false;
  private scanning = false;
  private root: SizeNode | undefined;
  private text = '';
  private depth: number;

  constructor(readonly uri: vscode.Uri, private readonly onDispose: () => void,
    level = config().get<number>('terminal.maxDepth', 2)) {
    this.depth = Math.max(1, Math.min(20, Math.floor(level) || 2));
  }

  open(): void { void this.refresh(); }
  close(): void { this.dispose(); }

  handleInput(data: string): void {
    if (this.disposed) return;
    if (data.toLowerCase() === 'r') void this.refresh();
    else if (data.toLowerCase() === 'q' || data === '\x04') this.dispose();
    else if (data === '\x03' && this.scanning) {
      this.generation++;
      this.scanning = false;
      this.display(t('Scan cancelled. Press R to retry.', '统计已取消，按 R 重试。'));
    } else if (data === '+' || data === '=') {
      this.depth = Math.min(20, this.depth + 1);
      if (this.root && !this.scanning) this.render();
    } else if (data === '-') {
      this.depth = Math.max(1, this.depth - 1);
      if (this.root && !this.scanning) this.render();
    }
  }

  private async refresh(): Promise<void> {
    const generation = ++this.generation;
    this.scanning = true;
    this.display(t('Calculating directory sizes… Ctrl+C to cancel.', '正在统计目录大小… 按 Ctrl+C 取消。'));
    let reported = 0;
    try {
      const root = await scanFolder(this.uri, {
        concurrency: config().get<number>('concurrency', 16),
        isCancelled: () => this.disposed || generation !== this.generation,
        onProgress: entries => {
          if (this.disposed || generation !== this.generation || Date.now() - reported < 200) return;
          reported = Date.now();
          this.write.fire(`\r\x1b[2K${t(`Scanned ${entries.toLocaleString()} entries…`, `已扫描 ${entries.toLocaleString()} 项…`)}`);
        }
      });
      if (this.disposed || generation !== this.generation) return;
      this.root = root;
      this.scanning = false;
      this.render();
    } catch (error) {
      if (this.disposed || generation !== this.generation || error instanceof ScanCancelled) return;
      this.scanning = false;
      this.display(t(`Unable to calculate sizes: ${terminalText(String(error))}\nPress R to retry.`, `无法统计大小：${terminalText(String(error))}\n按 R 重试。`));
    }
  }

  private render(): void {
    if (!this.root) return;
    const tree = formatSizeTree(this.root, {
      unitSystem: units(), sortBy: config().get<string>('sortBy', 'size'), maxDepth: this.depth,
      maxEntries: config().get<number>('terminal.maxEntries', 500)
    });
    const root = this.root;
    const lines = [tree.lines.join('\n'), '',
      t(`Total: ${formatSize(root.size, units())} · ${root.files.toLocaleString()} files · ${root.folders.toLocaleString()} folders`,
        `总计：${formatSize(root.size, units())} · ${root.files.toLocaleString()} 个文件 · ${root.folders.toLocaleString()} 个文件夹`)];
    if (root.errors) lines.push(t(`Partial total: ${root.errors} inaccessible entries ([!]); use the sidebar for details.`,
      `部分统计：${root.errors} 项无法读取（[!]），详见侧边栏。`));
    if (root.error) lines.push(terminalText(root.error));
    if (root.skipped) lines.push(t(`Skipped ${root.skipped} links / unsupported entries.`, `已跳过 ${root.skipped} 个链接或不支持的条目。`));
    if (tree.hiddenByDepth) lines.push(t('[…] More children hidden at this depth. Press + to expand.', '[…] 当前层级下还有子项，按 + 展开更多层。'));
    if (tree.truncated) lines.push(t('Output limited by terminal.maxEntries. Choose a smaller folder or increase the limit in settings.',
      '输出已达到 terminal.maxEntries 上限，请选择更小的文件夹或在设置中调大上限。'));
    this.display(lines.join('\n'));
  }

  private display(body: string): void {
    if (this.disposed) return;
    this.text = `${t('File Browser Plus — Directory Tree', '增强文件浏览器 — 目录大小树')}\n${terminalText(this.uri.fsPath)}\n`
      + t(`Depth ${this.depth} · R refresh · +/- depth · Q close\n\n`, `层级 ${this.depth} · R 刷新 · +/- 层级 · Q 关闭\n\n`) + body + '\n';
    this.write.fire(`\x1b[2J\x1b[H${this.text.replace(/\r?\n/g, '\r\n')}`);
  }

  snapshot(): { uri: string; text: string; scanning: boolean } {
    return { uri: this.uri.toString(), text: this.text, scanning: this.scanning };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.exit.fire();
    this.exit.dispose();
    this.write.dispose();
    this.onDispose();
  }
}
