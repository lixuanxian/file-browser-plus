const root = document.querySelector('main');
const status = document.querySelector('[role=status]');
const canvas = document.querySelector('canvas');
const previous = document.getElementById('previous');
const next = document.getElementById('next');
let documentProxy;
let current = 1;
let workerUrl;

async function render() {
  previous.disabled = next.disabled = true;
  try {
    const page = await documentProxy.getPage(current);
    const size = page.getViewport({ scale: 1 });
    const scale = Math.min(2, 3000 / Math.max(size.width, size.height));
    const viewport = page.getViewport({ scale });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    page.cleanup();
    status.textContent = current + ' / ' + documentProxy.numPages;
    previous.disabled = current <= 1;
    next.disabled = current >= documentProxy.numPages;
  } catch (error) { status.textContent = String(error); }
}
previous.addEventListener('click', () => { current--; void render(); });
next.addEventListener('click', () => { current++; void render(); });

try {
  const base = root.dataset.library;
  const pdfjs = await import(base + 'pdf.min.mjs');
  const response = await fetch(base + 'pdf.worker.min.mjs');
  if (!response.ok) throw new Error('Could not load the bundled PDF worker.');
  workerUrl = URL.createObjectURL(new Blob([await response.arrayBuffer()], { type: 'text/javascript' }));
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  documentProxy = await pdfjs.getDocument({
    url: root.dataset.url, cMapUrl: base + 'cmaps/', cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/', wasmUrl: base + 'wasm/', iccUrl: base + 'iccs/',
    useWorkerFetch: false, isEvalSupported: false, enableXfa: false
  }).promise;
  await render();
} catch (error) {
  status.textContent = root.dataset.error + ' ' + String(error.message || error);
}
window.addEventListener('pagehide', () => { if (workerUrl) URL.revokeObjectURL(workerUrl); });
