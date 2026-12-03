import { readPsd } from 'ag-psd';

const main = document.querySelector('main');
const status = document.querySelector('[role=status]');
async function show() {
  const response = await fetch(main.dataset.url);
  if (!response.ok) throw new Error('Cannot read Photoshop file.');
  const bytes = await response.arrayBuffer();
  const header = new DataView(bytes);
  if (bytes.byteLength < 26 || header.getUint32(0) !== 0x38425053) throw new Error('Invalid Photoshop file.');
  const pixels = header.getUint32(14) * header.getUint32(18);
  if (pixels > 16000000) throw new Error('The design exceeds the 16-megapixel preview limit.');
  const psd = readPsd(bytes, { skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
  if (!psd.canvas) throw new Error('No composite image was saved with this design.');
  psd.canvas.setAttribute('aria-label', main.dataset.name);
  main.append(psd.canvas);
  status.textContent = psd.width + ' × ' + psd.height;
}
show().catch(error => { status.textContent = String(error.message || error); });
