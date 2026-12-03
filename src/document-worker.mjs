import { parentPort, workerData } from 'node:worker_threads';
import { renderNativeWps, renderBinaryWorkbook } from './wps-reader.mjs';
import { renderData } from './data-reader.mjs';
import { renderOffice, renderDesignArchive } from './office';
const { bytes, kind, ext, zh } = workerData;
async function render() {
  if (['delimited','parquet','sqlite'].includes(kind)) return renderData(bytes, kind, ext, zh);
  if (ext === 'xlsb') return renderBinaryWorkbook(bytes);
  if (kind === 'designArchive') return renderDesignArchive(bytes, ext, zh);
  if (['wps','wpt','et','ett','dps','dpt'].includes(ext) && bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    return renderNativeWps(bytes, kind, zh);
  }
  return renderOffice(bytes, kind, zh);
}
render().then(result => parentPort.postMessage({ result }),
  error => parentPort.postMessage({ error: String(error.message || error) }));
