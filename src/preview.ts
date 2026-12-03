import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import { runWorker } from './worker';
import { previewKind, type PreviewKind } from './formats';
import { escapeHtml as e } from './html';
import { renderHtml, renderMarkdown } from './markup';
import { t } from './text';

async function readLimited(uri: vscode.Uri, maxMiB: number): Promise<Uint8Array> {
  const limit = maxMiB * 1024 * 1024;
  const message = t(`Preview limit: ${maxMiB} MiB.`, `此预览的大小上限为 ${maxMiB} MiB。`);
  if ((await vscode.workspace.fs.stat(uri)).size > limit) throw new Error(message);
  const bytes = await vscode.workspace.fs.readFile(uri);
  if (bytes.byteLength > limit) throw new Error(message);
  return bytes;
}

export class FilePreview implements vscode.Disposable {
  private readonly panel: vscode.WebviewPanel;
  private readonly media: vscode.Uri;
  private readonly library: vscode.Uri;
  private readonly visuals: vscode.Uri;
  private decoding = false;
  private links: vscode.Uri[] = [];
  private readonly directory: vscode.Uri;
  private pending: AbortController | undefined;
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners: vscode.Disposable[] = [];
  constructor(private readonly uri: vscode.Uri, private readonly kind: PreviewKind, extensionUri: vscode.Uri, onClose: () => void) {
    this.directory = vscode.Uri.joinPath(uri, '..');
    this.media = vscode.Uri.joinPath(extensionUri, 'media');
    this.library = vscode.Uri.joinPath(extensionUri, 'dist', 'pdfjs');
    this.visuals = vscode.Uri.joinPath(extensionUri, 'dist', 'visuals');
    this.panel = vscode.window.createWebviewPanel('fileBrowserPlus.preview', uri.path.split('/').pop() || uri.path,
      vscode.ViewColumn.Active, { enableScripts: ['pdf','audio','video','image','model','photoshop','markdown'].includes(kind),
        localResourceRoots: [this.directory, this.media, this.library, this.visuals], retainContextWhenHidden: true });
    this.panel.webview.html = this.page('<main role="status" aria-busy="true">' + e(t('Loading…','正在加载…')) + '</main>',
      `default-src 'none'; style-src ${this.panel.webview.cspSource};`);
    if (kind === 'audio' || kind === 'video') this.listeners.push(this.panel.webview.onDidReceiveMessage(message => {
      if (message?.action === 'decode') void this.decode();
    }));
    if (kind === 'markdown') this.listeners.push(this.panel.webview.onDidReceiveMessage(message => {
      if (message?.action !== 'openLink' || !Number.isSafeInteger(message.index)) return;
      const target = this.links[message.index];
      if (target) void vscode.commands.executeCommand('fileBrowserPlus.preview', target);
    }));
    this.listeners.push(this.panel.onDidDispose(() => { this.dispose(); onClose(); }));
  }

  show(): void { this.panel.reveal(); }
  changed(uri: vscode.Uri): void {
    if (uri.toString() !== this.uri.toString() || this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.refresh(); }, 250);
  }

  private async decode(): Promise<void> {
    const signal = this.pending?.signal;
    if (!signal || signal.aborted || this.decoding) return;
    this.decoding = true;
    try {
      const bytes = await readLimited(this.uri, 64);
      const result = await runWorker<{ bytes: Uint8Array; mime: string }>('media-worker', {
        bytes, video: this.kind === 'video', ext: posix.extname(this.uri.path).slice(1).toLowerCase()
      }, signal, 70000);
      if (!signal.aborted) await this.panel.webview.postMessage({ type: 'decode', mime: result.mime, bytes: result.bytes });
    } catch (error) {
      if (!signal.aborted) await this.panel.webview.postMessage({ type: 'decode', error: error instanceof Error ? error.message : String(error) });
    } finally {
      if (signal === this.pending?.signal) this.decoding = false;
    }
  }

  private resource(uri: vscode.Uri): string { return this.panel.webview.asWebviewUri(uri).toString(); }

  private page(content: string, policy: string, className = ''): string {
    const css = e(this.resource(vscode.Uri.joinPath(this.media, 'preview.css')));
    return `<!doctype html><html lang="${e(vscode.env.language)}"><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="${e(policy)}">
      <meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="${css}"></head>
      <body class="${className}">${content}</body></html>`;
  }

  async refresh(): Promise<void> {
    if (this.disposed) return;
    this.pending?.abort();
    this.decoding = false;
    const controller = this.pending = new AbortController();
    const { signal } = controller;
    const source = this.panel.webview.cspSource;
    const base = `default-src 'none'; style-src ${source}; base-uri 'none'; form-action 'none';`;
    try {
      const html = await this.content(source, base, signal);
      if (!signal.aborted) this.panel.webview.html = html;
    } catch (error) {
      if (!signal.aborted) this.panel.webview.html = this.page('<main><h1>' + e(t('Preview unavailable', '无法预览')) +
        '</h1><p role="alert">' + e(error instanceof Error ? error.message : String(error)) + '</p></main>', base);
    }
  }

  private async content(source: string, base: string, signal: AbortSignal): Promise<string> {
    const url = e(this.resource(this.uri));
    const name = e(this.uri.path.split('/').pop() || this.uri.path);
    const nonce = randomBytes(18).toString('base64');
    if (this.kind === 'pdf') {
      const script = e(this.resource(vscode.Uri.joinPath(this.media, 'pdf.mjs')));
      const library = e(this.resource(this.library)) + '/';
      // Only the bundled entry script and its PDF.js module graph execute in this view.
      const policy = base + ` script-src 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'; worker-src blob:; connect-src ${source} blob:; font-src blob: ${source}; img-src blob: data:;`;
      return this.page(`<main class="pdf" data-library="${library}" data-url="${url}" data-error="${e(t('Cannot display PDF.', '无法显示 PDF。'))}">
        <nav aria-label="PDF"><button id="previous" disabled>${e(t('Previous page', '上一页'))}</button>
        <span role="status">${e(t('Loading…', '正在加载…'))}</span><button id="next" disabled>${e(t('Next page', '下一页'))}</button></nav>
        <canvas aria-label="${name}"></canvas></main><script type="module" nonce="${nonce}" src="${script}"></script>`, policy);
    }
    if (this.kind === 'image') {
      return this.page(`<main class="media"><img src="${url}" alt="${name}"><p id="error" role="alert" hidden>${e(t('Cannot display image.', '无法显示图片。'))}</p></main>
        <script nonce="${nonce}">const img=document.querySelector('img');const fail=()=>document.querySelector('#error').hidden=false;
        img.addEventListener('error',fail);if(img.complete && !img.naturalWidth)fail();</script>`, base + ` script-src 'nonce-${nonce}'; img-src ${source};`);
    }
    if (this.kind === 'audio' || this.kind === 'video') {
      const video = this.kind === 'video';
      const script = e(this.resource(vscode.Uri.joinPath(this.media, 'playback.js')));
      const limit = video ? t('Converted preview · up to 90 seconds', '转码预览 · 最多 90 秒') : t('Converted preview · up to 5 minutes', '转码预览 · 最多 5 分钟');
      return this.page(`<main class="media"><${this.kind} controls preload="metadata" src="${url}" aria-label="${name}"></${this.kind}>
        <div><button id="compatibility">${e(t('Play with bundled codecs','使用内置解码器播放'))}</button></div>
        <p role="status" class="note" data-loading="${e(t('Decoding recording…','正在解码…'))}" data-failed="${e(t('Cannot play recording.','无法播放。'))}" data-limit="${e(limit)}"></p></main>
        <script nonce="${nonce}" src="${script}"></script>`, base + ` script-src 'nonce-${nonce}'; media-src ${source} blob:;`);
    }
    if (this.kind === 'model' || this.kind === 'photoshop') {
      if ((await vscode.workspace.fs.stat(this.uri)).size > 64 * 1024 * 1024) throw new Error(t('Preview limit: 64 MiB.', '预览上限为 64 MiB。'));
      const ext = posix.extname(this.uri.path).slice(1).toLowerCase();
      const script = e(this.resource(vscode.Uri.joinPath(this.visuals, this.kind + '.js')));
      const model = this.kind === 'model';
      const decoder = (name: string) => e(this.resource(vscode.Uri.joinPath(this.visuals, 'draco', name)));
      const decoderData = model ? ` data-draco-js="${decoder('draco_wasm_wrapper.js')}" data-draco-wasm="${decoder('draco_decoder.wasm')}"` : '';
      const modelPolicy = model ? " 'wasm-unsafe-eval'; worker-src blob:;" : ';';
      const tools = model ? `<div class="model-tools"><button id="reset">${e(t('Fit model','适应视图'))}</button>
        <span class="note">${e(t('Drag to orbit · Scroll to zoom','拖动旋转 · 滚轮缩放'))}</span></div>
        <div id="viewport" aria-label="${name}"></div>` : '';
      return this.page(`<main class="${this.kind}" data-url="${url}" data-ext="${e(ext)}" data-name="${name}"${decoderData}
        data-wireframe="${e(t('Wireframe view','线框视图'))}">${tools}<p role="status">${e(t('Loading…','正在加载…'))}</p></main>
        <script type="module" nonce="${nonce}" src="${script}"></script>`, base + ` script-src 'nonce-${nonce}'${modelPolicy} img-src ${source} blob: data:; connect-src ${source} blob: data:;`);
    }

    const resolve = (parts: string[]) => this.resource(vscode.Uri.joinPath(this.directory, ...parts));
    if (this.kind === 'markdown' || this.kind === 'html') {
      const text = new TextDecoder().decode(await readLimited(this.uri, 2));
      signal.throwIfAborted();
      if (this.kind === 'markdown') {
        this.links = [];
        const content = renderMarkdown(text, resolve, t('Contents', '目录'), parts => {
          this.links.push(vscode.Uri.joinPath(this.directory,...parts));
          return String(this.links.length-1);
        });
        const script = e(this.resource(vscode.Uri.joinPath(this.media, 'markdown.js')));
        return this.page('<main>' + content + '</main><script nonce="' + nonce + '" src="' + script + '"></script>',
          base + ` img-src ${source}; script-src 'nonce-${nonce}';`);
      }
      const content = renderHtml(text, resolve);
      const policy = `default-src 'none'; img-src ${source}; media-src ${source}; style-src 'unsafe-inline' ${source}; base-uri 'none'; form-action 'none'`;
      // The document owns this script-disabled webview. Its local images and styles load through VS Code.
      return `<!doctype html><html lang="${e(vscode.env.language)}"><head><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="${e(policy)}">
        <meta name="viewport" content="width=device-width,initial-scale=1"><style>body{background:white;color:#222}img{max-width:100%;height:auto}</style>
        </head><body>${content}</body></html>`;
    }

    const bytes = await readLimited(this.uri, this.kind === 'sqlite' || this.kind === 'parquet' ? 64 : 32);
    const html = await runWorker<string>('document-worker', { bytes, kind: this.kind, ext: posix.extname(this.uri.path).slice(1).toLowerCase(),
      zh: /^zh\b/i.test(vscode.env.language) }, signal);
    return this.page('<main>' + (html.trim() || '<p>' + e(t('This document has no previewable text.', '此文档没有可预览的文本。')) + '</p>') + '</main>', ['word','presentation','designArchive'].includes(this.kind) ? base + ' img-src data:;' : base);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pending?.abort();
    if (this.timer) clearTimeout(this.timer);
    for (const listener of this.listeners) listener.dispose();
    this.panel.dispose();
  }
}

export class Previews implements vscode.Disposable {
  private readonly panels = new Map<string, FilePreview>();
  private readonly events: vscode.Disposable[];
  constructor(private readonly extensionUri: vscode.Uri) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    const changed = (uri: vscode.Uri) => this.panels.get(uri.toString())?.changed(uri);
    this.events = [watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed),
      vscode.workspace.onDidSaveTextDocument(doc => changed(doc.uri))];
  }
  async open(uri: vscode.Uri): Promise<void> {
    const kind = previewKind(uri.path);
    if (!kind) { await vscode.commands.executeCommand('vscode.open', uri); return; }
    const key = uri.toString();
    let panel = this.panels.get(key);
    if (panel) panel.show();
    else {
      panel = new FilePreview(uri, kind, this.extensionUri, () => this.panels.delete(key));
      this.panels.set(key, panel);
    }
    await panel.refresh();
  }
  dispose(): void {
    for (const d of this.events) d.dispose();
    for (const panel of this.panels.values()) panel.dispose();
    this.panels.clear();
  }
}
