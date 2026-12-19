import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import { runWorker } from './worker';
import { fileFormat, previewFormats, previewKind, type PreviewKind } from './formats';
import { escapeHtml as e } from './html';
import { renderHtml, renderMarkdown } from './markup';
import { t } from './text';
import { units } from './explorer';
import { ArchiveListing } from './archive-listing';
import { ArchiveFiles, archiveScheme, type ArchiveView } from './archive-files';
import { archiveTable } from './archive-index';

import { MediaEndpoint, readLimited } from './playback';
import { approvedFileSize, readPreviewFile } from './preview-read';
import { GridSession } from './grid';
import { isIworkPackage, readIworkPackage } from './iwork-package';
import { templatePartials } from './template-partials';
import { fileHeading, gridView, pdfView, label } from './view-shell';

const JSON_LIMIT = 10_000_000;
const archiveTab = Symbol('archive');
const isGrid = (kind: PreviewKind, format: string) => ['sqlite','delimited','workbook','parquet'].includes(kind) ||
  (kind === 'opendocument' && ['ods','ots'].includes(format));
const openText = (uri: vscode.Uri) => vscode.commands.executeCommand('vscode.openWith', uri, 'default');

async function chooseFormat(uri: vscode.Uri): Promise<string | undefined> {
  const options = [
    { label: 'SQLite', description: '.sqlite, .sqlite3, .db', format: 'sqlite' },
    { label: t('Archive', '压缩包'), description: t('Detect archive format', '自动识别压缩格式'), format: 'archive' },
    ...previewFormats.filter(format => previewKind('', format) !== 'sqlite').sort().map(format =>
      ({ label: format.toUpperCase(), description: '.' + format, format }))
  ];
  return (await vscode.window.showQuickPick(options, { title: t('Preview With…', '选择预览方式…') + ' · ' + posix.basename(uri.path),
    matchOnDescription: true }))?.format;
}

class FilePreview implements vscode.Disposable {
  private readonly panel: vscode.WebviewPanel;
  private archiveView: ArchiveView | undefined;
  private archiveToken = '';
  private archiveClick = 0;
  private uriLease: vscode.Disposable | undefined;
  private readonly media: vscode.Uri;
  private readonly library: vscode.Uri;
  private readonly visuals: vscode.Uri;
  private player: MediaEndpoint | undefined;
  private autoplay = true;
  private grid: GridSession | undefined;
  private json: string | undefined;
  private templateVariables: string | undefined;
  private scanPage = 1;
  private templateDependencies = new Set<string>();
  private links: vscode.Uri[] = [];
  private readonly directory: vscode.Uri;
  private pending: AbortController | undefined;
  private refreshing: Promise<void> | undefined;
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners: vscode.Disposable[] = [];
  constructor(private uri: vscode.Uri, private readonly kind: PreviewKind, public format: string, extensionUri: vscode.Uri, private readonly offset: number,
    onClose: () => void, private readonly archive: ArchiveListing, private readonly members: ArchiveFiles,
    private readonly openMember: (uri: vscode.Uri, format?: string) => Promise<void>, editor?: vscode.WebviewPanel) {
    this.directory = vscode.Uri.joinPath(uri, '..');
    this.media = vscode.Uri.joinPath(extensionUri, 'media');
    this.library = vscode.Uri.joinPath(extensionUri, 'dist', 'pdfjs');
    this.visuals = vscode.Uri.joinPath(extensionUri, 'dist', 'visuals');
    const options: vscode.WebviewOptions = {
      enableScripts: isGrid(kind, format) || ['archive','json','pdf','audio','video','image','model','photoshop','markdown','template','scan'].includes(kind),
      localResourceRoots: kind === 'archive' ? [this.media] : [this.directory, this.media, this.library, this.visuals]
    };
    this.panel = editor ?? vscode.window.createWebviewPanel('fileBrowserPlus.preview', posix.basename(uri.path),
      vscode.ViewColumn.Active, { ...options, retainContextWhenHidden: true });
    if (editor) editor.webview.options = options;
    this.uriLease = members.retain(uri);
    this.loading();
    if (kind === 'audio' || kind === 'video') {
      this.player = new MediaEndpoint(this.panel.webview, kind === 'video', format);
      this.listeners.push(this.player);
    }
    this.listeners.push(this.panel.webview.onDidReceiveMessage(msg => {
      if (kind === 'archive' && this.archiveToken && msg?.token === this.archiveToken)
        void this.followArchive(msg.action, msg.index);
      if (msg?.action === 'grid') this.grid?.request(msg);
      if (kind === 'json' && msg?.action === 'json' && this.json !== undefined) void this.panel.webview.postMessage({ type: 'json', text: this.json });
      if (kind === 'json' && msg?.action === 'text') void openText(uri);
      if (kind === 'scan' && msg?.action === 'scanPage' && Number.isSafeInteger(msg.page) && msg.page > 0) {
        this.scanPage = msg.page;
        void this.refresh();
      }
      if (kind === 'template' && (msg?.action === 'resetVariables' || (msg?.action === 'renderTemplate' && typeof msg.json === 'string' && msg.json.length <= 131072))) {
        this.templateVariables = msg.action === 'resetVariables' ? undefined : msg.json;
        void this.refresh();
      }
    }));
    if (kind === 'markdown') this.listeners.push(this.panel.webview.onDidReceiveMessage(message => {
      if (message?.action !== 'openLink' || !Number.isSafeInteger(message.index)) return;
      const target = this.links[message.index];
      if (target) void vscode.commands.executeCommand('fileBrowserPlus.preview', target);
    }));
    this.listeners.push(this.panel.onDidDispose(() => { this.dispose(); onClose(); }));
  }

  matches(uri: vscode.Uri): boolean { return this.uri.toString() === uri.toString(); }

  show(offset?: number): void {
    this.panel.reveal();
    if (this.player) void this.player.send({ type: 'startPlayback', offset });
  }
  showArchive(uri: vscode.Uri, format: string): Promise<void> {
    this.show();
    if (this.uri.toString() !== uri.toString() || this.format !== format) {
      const nextLease = this.members.retain(uri);
      this.uriLease?.dispose();
      this.uriLease = nextLease;
      this.uri = uri;
      this.format = format;
      this.panel.title = posix.basename(uri.path);
      this.loading();
    } else if (this.refreshing && !this.pending?.signal.aborted) {
      return this.refreshing;
    }
    clearTimeout(this.timer);
    return this.refresh();
  }

  private async followArchive(action: unknown, index: unknown): Promise<void> {
    const back = action === 'parent';
    const target = back ? this.members.parent(this.uri) :
      (action === 'member' || action === 'previewWith') && typeof index === 'number' && Number.isSafeInteger(index) ? this.archiveView?.member(index) : undefined;
    if (!target) return;
    const request = ++this.archiveClick;
    const lease = this.members.retain(target);
    try {
      if (!back) await this.members.verify(target);
      const format = back ? this.members.parentFormat(this.uri) : action === 'previewWith' ? await chooseFormat(target) : undefined;
      if (action === 'previewWith' && !format) return;
      if (!this.disposed && request === this.archiveClick) await this.openMember(target, format);
    } catch (error) {
      if (!this.disposed && request === this.archiveClick && !(error instanceof vscode.CancellationError))
        void vscode.window.showErrorMessage(String(error));
    } finally { lease?.dispose(); }
  }

  private archivePage(body: string, base: string): string {
    const token = this.archiveToken = randomBytes(18).toString('base64');
    const parent = this.members.parent(this.uri);
    const back = parent ? '<button type="button" data-parent>← '+label('Back to archive','返回压缩包')+' · '+e(posix.basename(parent.path))+'</button>' : '';
    const script = e(this.resource(vscode.Uri.joinPath(this.media,'archive.js')));
    return this.page('<main class="archive-view" data-token="'+token+'">'+back+body+'</main><script nonce="'+token+'" src="'+script+'"></script>',
      base + " script-src 'nonce-"+token+"';");
  }

  changed(uri: vscode.Uri): void {
    if (this.disposed || (!this.matches(uri) &&
        !(this.kind === 'iwork' && uri.toString().startsWith(this.uri.toString() + '/')))) return;
    if (this.kind === 'archive') this.pending?.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.autoplay = false; void this.refresh(); }, 250);
  }

  partialChanged(uri: vscode.Uri): void {
    if (this.templateDependencies.has(uri.toString())) this.changed(this.uri);
  }

  private resource(uri: vscode.Uri): string { return this.panel.webview.asWebviewUri(uri).toString(); }

  private loading(): void {
    this.panel.webview.html = this.page('<main role="status" aria-busy="true">' + e(t('Loading…','正在加载…')) + '</main>',
      `default-src 'none'; style-src ${this.panel.webview.cspSource};`);
  }

  private page(content: string, policy: string, className = ''): string {
    const css = e(this.resource(vscode.Uri.joinPath(this.media, 'preview.css')));
    return `<!doctype html><html lang="${e(vscode.env.language)}"><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="${e(policy)}">
      <meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="${css}"></head>
      <body class="${className}">${content}</body></html>`;
  }

  refresh(): Promise<void> {
    const job = this.render();
    this.refreshing = job;
    return job.finally(() => { if (this.refreshing === job) this.refreshing = undefined; });
  }

  private async render(): Promise<void> {
    if (this.disposed) return;
    this.pending?.abort();
    this.archiveToken = '';
    this.archiveClick++;
    this.archiveView?.dispose();
    this.archiveView = undefined;
    this.grid = undefined;
    this.json = undefined;
    this.player?.select(this.uri);
    const controller = this.pending = new AbortController();
    const { signal } = controller;
    const source = this.panel.webview.cspSource;
    const base = `default-src 'none'; style-src ${source}; base-uri 'none'; form-action 'none';`;
    try {
      const html = await this.content(source, base, signal);
      if (!signal.aborted) this.panel.webview.html = html;
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof vscode.CancellationError) { this.panel.dispose(); return; }
        const message = '<h1>' + label('Preview unavailable', '无法预览') + '</h1><p role="alert">' +
          e(error instanceof Error ? error.message : String(error)) + '</p>';
        this.panel.webview.html = this.kind === 'archive' ? this.archivePage(message,base) : this.page('<main>'+message+'</main>',base);
      }
    }
  }

  private async content(source: string, base: string, signal: AbortSignal): Promise<string> {
    const url = e(this.resource(this.uri));
    const name = e(this.uri.path.split('/').pop() || this.uri.path);
    const nonce = randomBytes(18).toString('base64');
    const ext = this.format;
    const heading = fileHeading(this.uri.path.split('/').pop() || this.uri.path, ext);
    const js = (file: string) => '<script nonce="' + nonce + '" src="' + e(this.resource(vscode.Uri.joinPath(this.media, file))) + '"></script>';
    const trusted = base + ` script-src 'nonce-${nonce}';`;
    if (this.kind === 'archive') {
      const directory = await this.archive.read(this.uri,signal,ext);
      signal.throwIfAborted();
      this.archiveView = this.members.attach(this.uri,directory);
      return this.archivePage(heading+archiveTable(directory,units(),/^zh\b/i.test(vscode.env.language)),base);
    }
    if (isGrid(this.kind, ext)) {
      const local = this.uri.scheme === 'file' && ['delimited', 'parquet', 'sqlite'].includes(this.kind);
      const input = local ? { filePath: this.uri.fsPath, maximum: await approvedFileSize(this.uri, signal) }
        : { bytes: await readPreviewFile(this.uri, signal) };
      signal.throwIfAborted();
      this.grid = new GridSession(this.panel.webview, { ...input, kind: this.kind, ext, zh: /^zh\b/i.test(vscode.env.language) }, signal);
      return this.page('<main class="grid-view">' + heading + gridView(this.kind === 'sqlite') + '</main>' + js('grid.js'), trusted, 'workspace');
    }
    if (this.kind === 'json') {
      const textButton = '<button id="source">' + label('Open as text','以文本打开') + '</button>';
      const size = (await vscode.workspace.fs.stat(this.uri)).size;
      const bytes = size <= JSON_LIMIT ? await vscode.workspace.fs.readFile(this.uri) : undefined;
      if (!bytes || bytes.byteLength > JSON_LIMIT) {
        return this.page('<main class="json-view">' + heading + textButton + '<p>' + label('This JSON exceeds the 10 MB tree limit.', '此 JSON 超过 10 MB 树视图上限。') + '</p></main>' + js('json.js'), trusted, 'workspace');
      }
      signal.throwIfAborted();
      this.json = new TextDecoder().decode(bytes);
      return this.page('<main class="json-view">' + heading + textButton +
        '<div id="tree"></div></main>' + js('json.js'), trusted, 'workspace');
    }
    if (this.kind === 'pdf') {
      const script = e(this.resource(vscode.Uri.joinPath(this.media, 'pdf.mjs')));
      const library = e(this.resource(this.library)) + '/';
      // Only the bundled entry script and its PDF.js module graph execute in this view.
      const policy = base + ` script-src 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'; worker-src blob:; connect-src ${source} blob:; font-src blob: ${source}; img-src blob: data:;`;
      return this.page(`<main class="pdf" data-library="${library}" data-url="${url}" data-error="${e(t('Cannot display PDF.', '无法显示 PDF。'))}">
        ${pdfView()}</main><script type="module" nonce="${nonce}" src="${script}"></script>`, policy, 'workspace');
    }
    if (this.kind === 'image') {
      const forced = ext !== fileFormat(this.uri.path);
      const mime = 'image/' + (ext === 'svg' ? 'svg+xml' : ext === 'jpg' ? 'jpeg' : ext === 'ico' ? 'x-icon' : ext);
      const imageSource = forced ? `data-url="${url}" data-mime="${e(mime)}"` : `src="${url}"`;
      return this.page(`<main class="image-view">${heading}<button id="zoom">${label('Actual size','实际大小')}</button><div class="image-stage"><img ${imageSource} alt="${name}"></div><p id="error" role="alert" hidden>${e(t('Cannot display image.', '无法显示图片。'))}</p></main>
        <script nonce="${nonce}">const img=document.querySelector('img');const fail=()=>document.querySelector('#error').hidden=false;
        const zoom=document.querySelector('#zoom');zoom.onclick=()=>{const actual=img.classList.toggle('actual');zoom.textContent=actual?'${label('Fit image','适应窗口')}':'${label('Actual size','实际大小')}';};img.addEventListener('error',fail);
        if(img.dataset.url) fetch(img.dataset.url).then(async response => {
          if(!response.ok) throw Error();
          const blob = await new Response(response.body, {headers:{'Content-Type':img.dataset.mime}}).blob();
          img.src = URL.createObjectURL(blob);
        }).catch(fail);
        else if(img.complete && !img.naturalWidth)fail();</script>`, trusted + (forced ? ` connect-src ${source}; img-src blob:;` : ` img-src ${source};`));
    }
    if (this.kind === 'audio' || this.kind === 'video') {
      const video = this.kind === 'video';
      return this.page(`<main class="player-view">${heading}<div class="player-stage ${video ? 'cinema' : 'audio-stage'}">
        ${video ? '' : '<div class="sound-mark" aria-hidden="true">♫</div>'}
        <${this.kind} controls preload="metadata" data-url="${url}" data-track="${e(this.uri.toString())}" data-offset="${this.autoplay ? this.offset : 0}" data-autoplay="${this.autoplay}" aria-label="${name}"></${this.kind}></div>
        <div class="player-tools"><button id="resume" hidden>${label('Play','播放')}</button><button id="compatibility">${label('Use bundled codecs','使用内置解码器')}</button><span id="play-status" role="status"></span></div></main>` +
        js('playback.js'), trusted + ` media-src ${source} blob:;`, 'workspace');
    }
    if (this.kind === 'model' || this.kind === 'photoshop') {
      if ((await vscode.workspace.fs.stat(this.uri)).size > 64 * 1024 * 1024) throw new Error(t('Preview limit: 64 MiB.', '预览上限为 64 MiB。'));
      const script = e(this.resource(vscode.Uri.joinPath(this.visuals, this.kind + '.js')));
      const model = this.kind === 'model';
      const decoder = (name: string) => e(this.resource(vscode.Uri.joinPath(this.visuals, 'draco', name)));
      const decoderData = model ? ` data-draco-js="${decoder('draco_wasm_wrapper.js')}" data-draco-wasm="${decoder('draco_decoder.wasm')}"` : '';
      const modelPolicy = model ? " 'wasm-unsafe-eval'; worker-src blob:;" : ';';
      const tools = model ? `<div class="model-tools"><button id="reset">${e(t('Fit model','适应视图'))}</button>
        <span class="note">${e(t('Drag to orbit · Scroll to zoom','拖动旋转 · 滚轮缩放'))}</span></div>
        <div id="viewport" aria-label="${name}"></div>` : '';
      return this.page(`<main class="${this.kind}" data-url="${url}" data-ext="${e(ext)}" data-name="${name}"${decoderData}
        data-wireframe="${e(t('Wireframe view','线框视图'))}">${heading}${tools}<p role="status">${e(t('Loading…','正在加载…'))}</p></main>
        <script type="module" nonce="${nonce}" src="${script}"></script>`, base + ` script-src 'nonce-${nonce}'${modelPolicy} img-src ${source} blob: data:; connect-src ${source} blob: data:;`);
    }

    const resolve = (parts: string[]) => this.resource(vscode.Uri.joinPath(this.directory, ...parts));
    if (this.kind === 'template') {
      const text = new TextDecoder().decode(await readLimited(this.uri, 1));
      const partials = await templatePartials(this.uri,text,ext,signal);
      signal.throwIfAborted();
      this.templateDependencies = partials.dependencies;
      const result = await runWorker<{json:string; html?:string; error?:string}>('template-worker',
        { source:text, ext, partials:partials.files, variables:this.templateVariables, zh:/^zh\b/i.test(vscode.env.language) }, signal);
      const policy = base.replace('style-src ', "style-src 'unsafe-inline' ") + ` script-src 'nonce-${nonce}'; frame-src 'self' about:; img-src ${source}; media-src ${source};`;
      const document = '<!doctype html><meta charset="utf-8"><style>body{color:#222;background:white;font:16px system-ui;margin:1rem}img{max-width:100%}</style>' +
        renderHtml(result.html ?? '', resolve);
      const controls = '<details' + (result.error ? ' open' : '') + '><summary>' + label('Preview variables','预览变量') +
        '</summary><label for="variables">JSON</label><textarea id="variables" maxlength="131072" spellcheck="false">' + e(result.json) +
        '</textarea><p><button id="render">' + label('Render preview','渲染预览') + '</button> <button id="reset">' +
        label('Generate sample data','重新生成示例数据') + '</button></p></details>';
      return this.page('<main class="template-view">' + heading + controls + (result.error ? '<p role="alert">' + e(result.error) + '</p>' :
        '<iframe sandbox="" title="' + label('Rendered template','模板预览') + '" srcdoc="' + e(document) + '"></iframe>') +
        '</main>' + js('template.js'), policy, 'workspace');
    }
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
        return this.page('<main class="document-view">' + heading + content + '</main><script nonce="' + nonce + '" src="' + script + '"></script>',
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

    const directory = this.kind === 'iwork' && ((await vscode.workspace.fs.stat(this.uri)).type & vscode.FileType.Directory);
    const input = directory ? { entries:await readIworkPackage(this.uri,signal) } : { bytes:await readLimited(this.uri, 32) };
    const html = await runWorker<string>('document-worker', { ...input, kind: this.kind, ext, page:this.scanPage,
      zh: /^zh\b/i.test(vscode.env.language) }, signal);
    const body = '<main class="document-view">' + heading + (html.trim() || '<p>' + label('This document has no previewable text.', '此文档没有可预览的文本。') + '</p>') + '</main>';
    if (this.kind === 'scan') return this.page(body + js('scan.js'),trusted + ' img-src data:;');
    return this.page(body, ['word','presentation','designArchive','email','ofd','epub','iwork','diagram'].includes(this.kind) ? base + ' img-src data:;' : base);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pending?.abort();
    this.archiveView?.dispose();
    this.uriLease?.dispose();
    if (this.timer) clearTimeout(this.timer);
    for (const listener of this.listeners) listener.dispose();
    this.panel.dispose();
  }
}

export class Previews implements vscode.Disposable, vscode.CustomReadonlyEditorProvider {
  private readonly panels = new Map<string | symbol, FilePreview>();
  private readonly archive = new ArchiveListing();
  private readonly members = new ArchiveFiles();
  private readonly textLeases = new Map<vscode.TextDocument,vscode.Disposable>();
  private archiveRequest = 0;
  private disposed = false;
  private readonly events: vscode.Disposable[];
  constructor(private readonly extensionUri: vscode.Uri) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    const changed = (uri: vscode.Uri) => {
      this.archive.invalidate(uri);
      this.members.invalidate(uri);
      for (const panel of this.panels.values()) {
        panel.changed(uri);
        panel.partialChanged(uri);
      }
    };
    this.events = [watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed),
      vscode.workspace.onDidOpenTextDocument(doc => {
        const lease = this.members.retain(doc.uri);
        if (lease) this.textLeases.set(doc,lease);
      }),
      vscode.workspace.onDidCloseTextDocument(doc => {
        this.textLeases.get(doc)?.dispose();
        this.textLeases.delete(doc);
      }),
      vscode.workspace.onDidSaveTextDocument(doc => changed(doc.uri))];
  }

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    const lease = this.members.retain(uri);
    return { uri, dispose: () => lease?.dispose() };
  }

  async resolveCustomEditor({ uri }: vscode.CustomDocument, editor: vscode.WebviewPanel, token: vscode.CancellationToken): Promise<void> {
    if (token.isCancellationRequested || this.disposed) return;
    const kind = previewKind(uri.path);
    if (!kind) throw new Error(t('Unsupported preview format.', '不支持此预览格式。'));
    // VS Code owns each split and its resource. Never retarget an editor as the shared archive tab.
    const key = Symbol('editor');
    const panel = new FilePreview(uri, kind, fileFormat(uri.path), this.extensionUri, 0, () => this.panels.delete(key),
      this.archive, this.members, (target, format) => this.open(target, undefined, undefined, format), editor);
    this.panels.set(key, panel);
    const cancellation = token.onCancellationRequested(() => editor.dispose());
    try { await panel.refresh(); }
    finally { cancellation.dispose(); }
  }

  async openWith(uri: vscode.Uri): Promise<void> {
    const format = await chooseFormat(uri);
    if (format) await this.open(uri, undefined, undefined, format);
  }

  async open(uri: vscode.Uri, offset?: number, browseDirectory?: (uri: vscode.Uri) => Promise<void>, selectedFormat?: string): Promise<void> {
    if (this.disposed) return;
    const format = selectedFormat ?? fileFormat(uri.path);
    const kind = previewKind(uri.path, selectedFormat);
    // Commands resolve directories asynchronously. A slower provider must not override a later archive selection.
    const request = kind === 'archive' ? ++this.archiveRequest : undefined;
    if (browseDirectory) {
      const superseded = () => this.disposed || (request !== undefined && request !== this.archiveRequest);
      let stat: vscode.FileStat;
      try { stat = await vscode.workspace.fs.stat(uri); }
      catch (error) {
        if (superseded()) return;
        if (kind === 'archive') this.archive.invalidate(uri);
        throw error;
      }
      if (superseded()) return;
      if ((stat.type & vscode.FileType.Directory) && !(kind === 'iwork' && await isIworkPackage(uri))) return browseDirectory(uri);
    }
    if (!kind) {
      if (uri.scheme === archiveScheme) await openText(uri);
      else await vscode.commands.executeCommand('vscode.open', uri);
      return;
    }
    if (kind === 'json' && (await vscode.workspace.fs.stat(uri)).size > JSON_LIMIT) { await openText(uri); return; }
    for (const preview of this.panels.values()) {
      if (preview.matches(uri) && preview.format === format && preview !== this.panels.get(archiveTab)) {
        preview.show(offset);
        return;
      }
    }
    const key = kind === 'archive' ? archiveTab : uri.toString();
    let panel = this.panels.get(key);
    if (panel && kind === 'archive') return panel.showArchive(uri, format);
    panel?.dispose();
    panel = new FilePreview(uri, kind, format, this.extensionUri, offset ?? 0, () => {
      this.panels.delete(key);
      if (key === archiveTab) this.archiveRequest++;
    }, this.archive, this.members, (target, format) => this.open(target, undefined, undefined, format));
    this.panels.set(key, panel);
    await panel.refresh();
  }
  dispose(): void {
    this.disposed = true;
    for (const d of this.events) d.dispose();
    for (const panel of this.panels.values()) panel.dispose();
    this.panels.clear();
    this.archive.dispose();
    for (const lease of this.textLeases.values()) lease.dispose();
    this.textLeases.clear();
    this.members.dispose();
  }
}
