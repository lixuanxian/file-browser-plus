import { parentPort, workerData } from 'node:worker_threads';
import { zipSync } from 'fflate';
import { renderNativeWps } from './wps-reader.mjs';
import { renderOffice, renderDesignArchive } from './office';
import { readDocument } from './read-document.mjs';
const { kind, ext, zh } = workerData;
const bytes = workerData.entries ? zipSync(workerData.entries,{level:0}) : workerData.bytes;
async function render() {
  if (kind === 'designArchive') return renderDesignArchive(bytes, ext, zh);
  if (['wps','wpt','dps','dpt','doc','ppt'].includes(ext) && bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    return renderNativeWps(bytes, kind, zh);
  }
  if (['email','richText','epub','ofd','diagram','scan','iwork'].includes(kind) ||
      (ext === 'doc' && Buffer.from(bytes.subarray(0,5)).toString() === '{\\rtf')) {
    return readDocument(bytes, ext, zh, workerData.page);
  }
  return renderOffice(bytes, kind, zh);
}
render().then(result => parentPort.postMessage({ result }),
  error => parentPort.postMessage({ error: String(error.message || error) }));
