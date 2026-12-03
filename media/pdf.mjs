const root = document.querySelector('.pdf');
const scroller = root.querySelector('.pdf-scroll');
const status = root.querySelector('[role=status]');
const field = document.getElementById('page');
const zoom = document.getElementById('zoom');
const previous = document.getElementById('previous');
const next = document.getElementById('next');
let workerUrl, documentProxy, pdfjs, fallbackSize, observer, current = 1;
const slots = [];
const active = new Map();
const dimensions = new Map();
const zh = document.documentElement.lang.startsWith('zh');

function scaleFor(size) {
  const width = Math.max(32, scroller.clientWidth - 40) / size.width;
  if (zoom.value === 'width') return width;
  if (zoom.value === 'page') return Math.min(width, Math.max(32, scroller.clientHeight - 28) / size.height);
  return Number(zoom.value) / 100 * 96 / 72;
}
function layout(slot, size) {
  const scale = scaleFor(size);
  slot.style.width = Math.round(size.width * scale) + 'px';
  slot.style.height = Math.round(size.height * scale) + 'px';
  slot.style.setProperty('--total-scale-factor', scale * (size.userUnit || 1));
  return scale;
}
function release(slot) {
  const job = active.get(slot);
  if (!job) return;
  active.delete(slot);
  job.task?.cancel();
  job.text?.cancel();
  slot.replaceChildren();
  job.page?.cleanup();
}
async function paint(slot) {
  if (active.has(slot)) return;
  const job = {};
  active.set(slot, job);
  try {
    const n = Number(slot.dataset.page);
    const page = await documentProxy.getPage(n);
    if (active.get(slot) !== job) return;
    job.page = page;
    const size = page.getViewport({scale:1});
    dimensions.set(n, size);
    const viewport = page.getViewport({scale:layout(slot,size)});
    const ratio = Math.min(window.devicePixelRatio || 1, 4096 / Math.max(viewport.width, viewport.height), Math.sqrt(8_000_000 / (viewport.width * viewport.height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
    canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
    const layer = document.createElement('div');
    layer.className = 'textLayer';
    slot.replaceChildren(canvas, layer);
    job.task = page.render({canvas, viewport, transform:[ratio,0,0,ratio,0,0]});
    await job.task.promise;
    if (active.get(slot) !== job) return;
    job.text = new pdfjs.TextLayer({container:layer, viewport, textContentSource:page.streamTextContent()});
    await job.text.render();
  } catch (error) {
    if (active.get(slot) === job) status.textContent = root.dataset.error + ' ' + error.message;
  }
}
function go(n) {
  if (!slots.length) return;
  n = Math.min(slots.length, Math.max(1, n || 1));
  scroller.scrollTop = slots[n-1].offsetTop - 14;
  indicate(n);
}
function indicate(n) {
  current = n;
  if (document.activeElement !== field) field.value = n;
  previous.disabled = n <= 1;
  next.disabled = n >= slots.length;
}
previous.onclick = () => go(current - 1);
next.onclick = () => go(current + 1);
field.onchange = () => { go(parseInt(field.value)); field.value = current; };
scroller.onscroll = () => {
  if (!slots.length) return;
  const line = scroller.scrollTop + Math.min(scroller.clientHeight * .5, 280);
  let a = 0, b = slots.length;
  while (a + 1 < b) { const mid = (a + b) >>> 1; if (slots[mid].offsetTop <= line) a = mid; else b = mid; }
  indicate(scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1 ? slots.length : a + 1);
};
let lastLayout;
function resize() {
  if (!slots.length || !scroller.clientWidth) return;
  const layoutKey = [scroller.clientWidth, scroller.clientHeight, zoom.value].join('/');
  if (layoutKey === lastLayout) return;
  lastLayout = layoutKey;
  observer.disconnect();
  for (const slot of slots) {
    release(slot);
    layout(slot, dimensions.get(Number(slot.dataset.page)) || fallbackSize);
    observer.observe(slot);
  }
  go(current);
}
zoom.onchange = resize;
new ResizeObserver(resize).observe(scroller);
try {
  const base = root.dataset.library;
  pdfjs = await import(base + 'pdf.min.mjs');
  const response = await fetch(base + 'pdf.worker.min.mjs');
  if (!response.ok) throw new Error('Could not load PDF reader.');
  workerUrl = URL.createObjectURL(new Blob([await response.arrayBuffer()], {type:'text/javascript'}));
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  documentProxy = await pdfjs.getDocument({url:root.dataset.url, cMapUrl:base+'cmaps/', cMapPacked:true,
    standardFontDataUrl:base+'standard_fonts/', wasmUrl:base+'wasm/', iccUrl:base+'iccs/',
    useWorkerFetch:false, isEvalSupported:false, enableXfa:false}).promise;
  fallbackSize = (await documentProxy.getPage(1)).getViewport({scale:1});
  observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) void paint(entry.target);
      else release(entry.target);
    }
  }, {root:scroller, rootMargin:'240px 0px'});
  const fragment = document.createDocumentFragment();
  for (let n = 1; n <= documentProxy.numPages; n++) {
    const slot = document.createElement('article');
    slot.className = 'pdf-page';
    slot.dataset.page = n;
    slot.setAttribute('aria-label', (zh ? '页 ' : 'Page ') + n);
    slots.push(slot);
    fragment.append(slot);
  }
  scroller.append(fragment);
  field.max = slots.length;
  document.getElementById('pages').textContent = '/ ' + slots.length;
  status.textContent = '';
  resize();
} catch (error) { status.textContent = root.dataset.error + ' ' + error.message; }
window.addEventListener('pagehide', () => {
  observer?.disconnect();
  if (workerUrl) URL.revokeObjectURL(workerUrl);
  void documentProxy?.destroy();
});
